/**
 * Text extraction.
 *
 * A CAS is a table, and a table only survives extraction if the *layout*
 * survives it. Concatenating every string in reading order gives
 * "HDFC Liquid Fund936.043 82.5077254.55" — unparseable. So text is collected
 * with its position from the text matrix, grouped into lines by Y, ordered by
 * X, and separated by a gap wide enough to be a column boundary.
 *
 * Only what a registrar's generator actually emits is handled: simple fonts
 * with a /Differences encoding or a standard one, and Identity-H CID fonts
 * with a /ToUnicode map, which is what produces the ₹ sign.
 */

import {
  Lexer, latin1, decodeStream, dictGet, resolve,
  isDict, isName, isStream, isBytes, isRef,
  type PdfDocument, type PdfDict, type PdfValue,
} from "./objects.ts";

interface Piece {
  x: number;
  y: number;
  text: string;
  /** Width in text space, so a column gap can be told from a kerning gap. */
  width: number;
  /** Whether `text` ends in a space, kept so a growing piece is never re-read. */
  spaced: boolean;
}

type Encoding = {
  /** Byte or CID → string. Absent entries fall back to Latin-1. */
  map: Map<number, string>;
  twoByte: boolean;
  /**
   * Code → advance in thousandths of the font size, from /Widths or /W. Null
   * when the font carries none (a standard-14 font), which falls back to the
   * half-em estimate.
   */
  widths: Map<number, number> | null;
  defaultWidth: number;
};

/** Without metrics, a glyph is taken to be half an em wide. */
const ESTIMATED_WIDTH = 500;

/** Every page's text, in document order, one entry per page. */
export function extractPages(doc: PdfDocument): string[] {
  const pages: string[] = [];
  for (const page of findPages(doc)) {
    const resources = dictGet(doc, page, "Resources");
    const content = contentBytes(doc, page);
    if (content.length === 0) continue;
    const pieces: Piece[] = [];
    extractPieces(doc, content, isDict(resources) ? resources : new Map(), IDENTITY, pieces, { forms: 0 });
    pages.push(layout(pieces));
  }
  return pages;
}

export function extractText(doc: PdfDocument): string {
  return extractPages(doc).join("\n\n");
}

function findPages(doc: PdfDocument): PdfDict[] {
  const out: PdfDict[] = [];

  const root = dictGet(doc, doc.trailer, "Root");
  const pagesNode = isDict(root) ? dictGet(doc, root, "Pages") : null;

  /*
   * IMPORT-4 · Each node once. A page tree is a tree, but a file can list the
   * same node twice in /Kids at every level: twenty levels of [next next] is
   * 1.4 KB that walks a million pages, and a few more levels ran the server
   * out of memory.
   */
  const visited = new Set<PdfDict>();
  const walk = (node: PdfValue, depth: number, inherited: PdfDict): void => {
    if (depth > 64 || !isDict(node) || visited.has(node)) return;
    visited.add(node);

    // /Resources and /MediaBox are inheritable; carry them down.
    const carried: PdfDict = new Map(inherited);
    for (const key of ["Resources", "MediaBox", "CropBox"]) {
      const v = node.get(key);
      if (v !== undefined) carried.set(key, v);
    }

    const type = dictGet(doc, node, "Type");
    if (isName(type) && type.name === "Page") {
      const merged: PdfDict = new Map(carried);
      for (const [k, v] of node) merged.set(k, v);
      out.push(merged);
      return;
    }

    const kids = dictGet(doc, node, "Kids");
    if (Array.isArray(kids)) {
      for (const kid of kids) {
        const child = resolve(doc, kid);
        // A page the tree names and the file does not hold: it stops early.
        if (isRef(kid) && child === null) doc.cutShort = true;
        walk(child, depth + 1, carried);
      }
    }
  };

  walk(pagesNode, 0, new Map());

  // A file whose page tree is unreachable — a broken /Root, most often — still
  // has its pages in the object map. Better a readable statement than a
  // correct refusal.
  if (out.length === 0) {
    for (const value of doc.objects.values()) {
      if (!isDict(value)) continue;
      const type = value.get("Type");
      if (isName(type) && type.name === "Page") out.push(value);
    }
  }
  return out;
}

function contentBytes(doc: PdfDocument, page: PdfDict): Uint8Array {
  const contents = dictGet(doc, page, "Contents");
  const streams = Array.isArray(contents) ? contents.map((c) => resolve(doc, c)) : [contents];
  // A page with no /Contents is a blank page. One whose content is referred
  // to and is not in the file is a page whose rows were lost with it.
  const named = Array.isArray(contents) ? contents : [page.get("Contents")];
  if (named.some((c, i) => isRef(c) && streams[i] === null)) doc.cutShort = true;

  const parts: Uint8Array[] = [];
  for (const s of streams) {
    if (isStream(s)) parts.push(decodeStream(doc, s), new Uint8Array([0x0a]));
  }

  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

// ---------------------------------------------------------------------------
// Fonts
// ---------------------------------------------------------------------------

/**
 * Each font's encoding, read once per document. Every `Tf` used to read the
 * font's /ToUnicode map again, and a page may select a font as often as it
 * likes: one full `<0000> <FFFF>` range selected a few thousand times, a few
 * bytes each, held the server for most of a minute.
 */
const encodings = new WeakMap<PdfDocument, Map<PdfDict, Encoding>>();

/**
 * How many entries `bfrange`s may expand to, across one document. A real
 * font's map is a few hundred; 65,536 is a whole two-byte font. Thousands of
 * full ranges are only ever an attack, and past this they are left unread.
 */
const MAX_CMAP_RANGE_ENTRIES = 1 << 20;
const cmapBudget = new WeakMap<PdfDocument, { left: number }>();

function encodingFor(doc: PdfDocument, font: PdfValue): Encoding {
  if (!isDict(font)) return { map: new Map(), twoByte: false, widths: null, defaultWidth: ESTIMATED_WIDTH };
  let cache = encodings.get(doc);
  if (!cache) encodings.set(doc, cache = new Map());
  const known = cache.get(font);
  if (known) return known;
  const encoding = readEncoding(doc, font);
  cache.set(font, encoding);
  return encoding;
}

function readEncoding(doc: PdfDocument, font: PdfDict): Encoding {
  const map = new Map<number, string>();

  const subtype = dictGet(doc, font, "Subtype");
  const composite = isName(subtype) && subtype.name === "Type0";

  const toUnicode = dictGet(doc, font, "ToUnicode");
  if (isStream(toUnicode)) {
    let budget = cmapBudget.get(doc);
    if (!budget) cmapBudget.set(doc, budget = { left: MAX_CMAP_RANGE_ENTRIES });
    parseCMap(latin1(decodeStream(doc, toUnicode)), map, budget);
  }

  // A simple font's /Differences array names glyphs: /uniXXXX forms, or the
  // standard Latin names. Some generators subset a font and renumber every
  // glyph it uses from code 64 up (/F /o /l /i …), so a code means nothing
  // until its name is read.
  const encoding = dictGet(doc, font, "Encoding");
  let base: string | null = isName(encoding) ? encoding.name : null;
  if (isDict(encoding)) {
    const baseEncoding = dictGet(doc, encoding, "BaseEncoding");
    if (isName(baseEncoding)) base = baseEncoding.name;
    const differences = dictGet(doc, encoding, "Differences");
    if (Array.isArray(differences)) {
      let code = 0;
      for (const entry of differences) {
        const value = resolve(doc, entry);
        if (typeof value === "number") { code = value; continue; }
        if (isName(value)) {
          const glyph = glyphToChar(value.name);
          if (glyph && !map.has(code)) map.set(code, glyph);
          code++;
        }
      }
    }
  }

  // What /Differences leaves alone reads through the base encoding. Only
  // WinAnsi differs from the Latin-1 fallback where it matters: 0x80–0x9F,
  // where it keeps the dashes, quotes and the euro sign.
  if (!composite && base === "WinAnsiEncoding") {
    for (const [code, char] of WIN_ANSI_HIGH) if (!map.has(code)) map.set(code, char);
  }

  const metrics = composite ? cidWidths(doc, font) : simpleWidths(doc, font);
  return { map, twoByte: composite, ...metrics };
}

/** A simple font's /FirstChar + /Widths, with /MissingWidth for the rest. */
function simpleWidths(doc: PdfDocument, font: PdfDict): Pick<Encoding, "widths" | "defaultWidth"> {
  const widths = dictGet(doc, font, "Widths");
  const first = dictGet(doc, font, "FirstChar");
  if (!Array.isArray(widths) || typeof first !== "number") return { widths: null, defaultWidth: ESTIMATED_WIDTH };
  const map = new Map<number, number>();
  widths.forEach((w, i) => {
    const value = resolve(doc, w);
    if (typeof value === "number") map.set(first + i, value);
  });
  const descriptor = dictGet(doc, font, "FontDescriptor");
  const missing = isDict(descriptor) ? dictGet(doc, descriptor, "MissingWidth") : null;
  return { widths: map, defaultWidth: typeof missing === "number" && missing > 0 ? missing : ESTIMATED_WIDTH };
}

/** A Type0 font's descendant /W array (`c [w…]` and `c1 c2 w` forms) and /DW. */
function cidWidths(doc: PdfDocument, font: PdfDict): Pick<Encoding, "widths" | "defaultWidth"> {
  const descendants = dictGet(doc, font, "DescendantFonts");
  const cid = Array.isArray(descendants) ? resolve(doc, descendants[0] ?? null) : null;
  if (!isDict(cid)) return { widths: null, defaultWidth: ESTIMATED_WIDTH };
  const dw = dictGet(doc, cid, "DW");
  const defaultWidth = typeof dw === "number" ? dw : 1000;
  const w = dictGet(doc, cid, "W");
  const map = new Map<number, number>();
  if (Array.isArray(w)) {
    const items = w.map((v) => resolve(doc, v));
    for (let i = 0; i < items.length;) {
      const start = items[i];
      const next = items[i + 1];
      if (typeof start !== "number") break;
      if (Array.isArray(next)) {
        next.forEach((v, k) => {
          const value = resolve(doc, v);
          if (typeof value === "number") map.set(start + k, value);
        });
        i += 2;
      } else {
        const last = next;
        const width = items[i + 2];
        if (typeof last !== "number" || typeof width !== "number") break;
        // Bounded: a range is a few hundred glyphs in any real font.
        for (let c = start; c <= last && c - start < 65536; c++) map.set(c, width);
        i += 3;
      }
    }
  }
  return { widths: map, defaultWidth };
}

/** The character codes in a shown string: two bytes each in a CID font. */
function codesOf(raw: Uint8Array, twoByte: boolean): number[] {
  const codes: number[] = [];
  if (twoByte) {
    for (let i = 0; i + 1 < raw.length; i += 2) codes.push((raw[i]! << 8) | raw[i + 1]!);
  } else {
    for (const b of raw) codes.push(b);
  }
  return codes;
}

/** WinAnsiEncoding's 0x80–0x9F, the only stretch where it is not Latin-1. */
const WIN_ANSI_HIGH: ReadonlyMap<number, string> = new Map([
  [0x80, "€"], [0x82, "‚"], [0x83, "ƒ"], [0x84, "„"], [0x85, "…"], [0x86, "†"], [0x87, "‡"],
  [0x88, "ˆ"], [0x89, "‰"], [0x8a, "Š"], [0x8b, "‹"], [0x8c, "Œ"], [0x8e, "Ž"],
  [0x91, "‘"], [0x92, "’"], [0x93, "“"], [0x94, "”"], [0x95, "•"], [0x96, "–"], [0x97, "—"],
  [0x98, "˜"], [0x99, "™"], [0x9a, "š"], [0x9b, "›"], [0x9c, "œ"], [0x9e, "ž"], [0x9f, "Ÿ"],
]);

/**
 * The standard glyph names of every WinAnsi character, in code order from
 * 0x20 to 0x7E and from 0xA0 to 0xFF. Single letters name themselves and are
 * handled apart.
 */
const ASCII_NAMES = (
  "space exclam quotedbl numbersign dollar percent ampersand quotesingle parenleft parenright " +
  "asterisk plus comma hyphen period slash zero one two three four five six seven eight nine " +
  "colon semicolon less equal greater question at"
).split(" ");
const ASCII_NAMES_2 = "bracketleft backslash bracketright asciicircum underscore grave".split(" ");
const ASCII_NAMES_3 = "braceleft bar braceright asciitilde".split(" ");
const LATIN1_NAMES = (
  "nbspace exclamdown cent sterling currency yen brokenbar section dieresis copyright ordfeminine " +
  "guillemotleft logicalnot sfthyphen registered macron degree plusminus twosuperior threesuperior " +
  "acute mu paragraph periodcentered cedilla onesuperior ordmasculine guillemotright onequarter " +
  "onehalf threequarters questiondown Agrave Aacute Acircumflex Atilde Adieresis Aring AE Ccedilla " +
  "Egrave Eacute Ecircumflex Edieresis Igrave Iacute Icircumflex Idieresis Eth Ntilde Ograve Oacute " +
  "Ocircumflex Otilde Odieresis multiply Oslash Ugrave Uacute Ucircumflex Udieresis Yacute Thorn " +
  "germandbls agrave aacute acircumflex atilde adieresis aring ae ccedilla egrave eacute ecircumflex " +
  "edieresis igrave iacute icircumflex idieresis eth ntilde ograve oacute ocircumflex otilde " +
  "odieresis divide oslash ugrave uacute ucircumflex udieresis yacute thorn ydieresis"
).split(" ");
const WIN_ANSI_HIGH_NAMES = (
  "Euro quotesinglbase florin quotedblbase ellipsis dagger daggerdbl circumflex perthousand Scaron " +
  "guilsinglleft OE Zcaron quoteleft quoteright quotedblleft quotedblright bullet endash emdash " +
  "tilde trademark scaron guilsinglright oe zcaron Ydieresis"
).split(" ");

const GLYPH_NAMES: ReadonlyMap<string, string> = (() => {
  const names = new Map<string, string>();
  ASCII_NAMES.forEach((n, i) => names.set(n, String.fromCharCode(0x20 + i)));
  ASCII_NAMES_2.forEach((n, i) => names.set(n, String.fromCharCode(0x5b + i)));
  ASCII_NAMES_3.forEach((n, i) => names.set(n, String.fromCharCode(0x7b + i)));
  LATIN1_NAMES.forEach((n, i) => names.set(n, String.fromCharCode(0xa0 + i)));
  [...WIN_ANSI_HIGH.values()].forEach((c, i) => names.set(WIN_ANSI_HIGH_NAMES[i]!, c));
  names.set("minus", "−");
  names.set("rupee", "₹");
  names.set("rupeeindian", "₹");
  // Read as a middle dot since the first CAS parser; HDFC's amounts rely on it.
  names.set("bullet", "·");
  return names;
})();

function glyphToChar(name: string): string | null {
  if (/^[A-Za-z]$/.test(name)) return name;
  const uni = /^uni([0-9A-Fa-f]{4})$/.exec(name) ?? /^u([0-9A-Fa-f]{4,6})$/.exec(name);
  if (uni) {
    const cp = parseInt(uni[1]!, 16);
    return cp <= 0x10ffff ? String.fromCodePoint(cp) : null;
  }
  // A suffixed variant (/one.tf, /a.sc) is the same character.
  return GLYPH_NAMES.get(name) ?? GLYPH_NAMES.get(name.split(".")[0]!) ?? null;
}

/** The `beginbfchar` / `beginbfrange` sections of a /ToUnicode CMap. */
function parseCMap(text: string, into: Map<number, string>, budget: { left: number }): void {
  const hexToString = (hex: string): string => {
    let out = "";
    for (let i = 0; i + 3 < hex.length + 1; i += 4) {
      const code = parseInt(hex.slice(i, i + 4), 16);
      if (!Number.isNaN(code)) out += String.fromCharCode(code);
    }
    return out;
  };

  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const pair of block[1]!.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      into.set(parseInt(pair[1]!, 16), hexToString(pair[2]!));
    }
  }

  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    const body = block[1]!;
    for (const r of body.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const from = parseInt(r[1]!, 16);
      const to = parseInt(r[2]!, 16);
      const start = parseInt(r[3]!, 16);
      for (let c = from; c <= to && c - from < 65536 && budget.left > 0; c++, budget.left--) {
        into.set(c, String.fromCharCode(start + (c - from)));
      }
    }
    for (const r of body.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*\[([\s\S]*?)\]/g)) {
      const from = parseInt(r[1]!, 16);
      let i = 0;
      for (const item of r[3]!.matchAll(/<([0-9A-Fa-f]+)>/g)) {
        into.set(from + i++, hexToString(item[1]!));
      }
    }
  }
}

function decode(raw: Uint8Array, encoding: Encoding): string {
  let out = "";
  if (encoding.twoByte) {
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const code = (raw[i]! << 8) | raw[i + 1]!;
      out += encoding.map.get(code) ?? "";
    }
    return out;
  }
  for (const b of raw) {
    out += encoding.map.get(b) ?? String.fromCharCode(b);
  }
  return out;
}

// ---------------------------------------------------------------------------
// The content stream
// ---------------------------------------------------------------------------

const IDENTITY = [1, 0, 0, 1, 0, 0];

/**
 * How many form XObjects one page may draw, nested or repeated. CDSL's CAS
 * draws each whole page as a single form; a page referencing the same form
 * thousands of times is a decompression bomb by another route.
 */
const MAX_FORMS_PER_PAGE = 64;
const MAX_FORM_DEPTH = 8;

/**
 * IMPORT-6 · How many pieces of text one page may hold. A page has room for
 * about a hundred lines of two hundred characters, so even a generator that
 * places every glyph on its own stays far under this. Uncapped, a 58 KB file
 * drawing "(a) Tj" two million times asked for 900 MB.
 */
const MAX_PIECES_PER_PAGE = 100_000;

/**
 * Collect positioned text from one content stream into `pieces`.
 *
 * `ctm` is the transform in force when this stream starts: identity for a
 * page, the caller's matrix times the form's /Matrix for a form XObject. Text
 * inside a form (`/Name Do`) is read with the form's own /Resources, because
 * that is where its fonts live — a CDSL CAS has no fonts on the page at all.
 */
function extractPieces(
  doc: PdfDocument, content: Uint8Array, resources: PdfDict, ctm: number[],
  pieces: Piece[], budget: { forms: number }, depth = 0,
): void {
  const fontsValue = dictGet(doc, resources, "Font");
  const fonts: PdfDict = isDict(fontsValue) ? fontsValue : new Map();
  const ctmStack: number[][] = [];
  const lexer = new Lexer(content);
  const stack: PdfValue[] = [];

  // Text state. Only what affects position is tracked.
  let tm = [1, 0, 0, 1, 0, 0];
  let tlm = [1, 0, 0, 1, 0, 0];
  let leading = 0;
  let fontSize = 1;
  let charSpacing = 0;
  let wordSpacing = 0;
  let horizontalScale = 1;
  let encoding: Encoding = { map: new Map(), twoByte: false, widths: null, defaultWidth: ESTIMATED_WIDTH };

  const multiply = (a: number[], b: number[]): number[] => [
    a[0]! * b[0]! + a[1]! * b[2]!,
    a[0]! * b[1]! + a[1]! * b[3]!,
    a[2]! * b[0]! + a[3]! * b[2]!,
    a[2]! * b[1]! + a[3]! * b[3]!,
    a[4]! * b[0]! + a[5]! * b[2]! + b[4]!,
    a[4]! * b[1]! + a[5]! * b[3]! + b[5]!,
  ];

  const show = (raw: Uint8Array): void => {
    const text = decode(raw, encoding);
    if (text === "") return;

    // The font's own widths where it has them. Registrars place glyphs one at
    // a time; with a half-em guess every letter of CAMS's "Redemption" looked
    // a column apart from the next and came out as "R e d e m p t i o n".
    const codes = codesOf(raw, encoding.twoByte);
    let glyphs = 0;
    for (const code of codes) {
      glyphs += encoding.widths ? encoding.widths.get(code) ?? encoding.defaultWidth : ESTIMATED_WIDTH;
    }
    const spaces = encoding.twoByte ? 0 : codes.filter((c) => c === 0x20).length;
    const advance =
      ((glyphs / 1000) * fontSize + codes.length * charSpacing + spaces * wordSpacing) * horizontalScale;

    // Text set at an angle — a watermark, a reference number down the margin
    // — is never part of a table, and read upright it lands one letter per
    // line through the middle of the statement.
    const a = tm[0]! * ctm[0]! + tm[1]! * ctm[2]!;
    const b = tm[0]! * ctm[1]! + tm[1]! * ctm[3]!;
    if (Math.abs(b) > Math.abs(a) * 0.01) {
      tm = multiply([1, 0, 0, 1, advance, 0], tm);
      return;
    }

    // Into the page's space, so text drawn inside a form lines up with text
    // drawn directly on the page.
    const x = tm[4]! * ctm[0]! + tm[5]! * ctm[2]! + ctm[4]!;
    const y = tm[4]! * ctm[1]! + tm[5]! * ctm[3]! + ctm[5]!;
    const width = advance * Math.abs(a);
    // Text set glyph by glyph, each starting exactly where the last ended, is
    // one piece: `layout` would join them anyway, and kept apart they count
    // against the cap below.
    const last = pieces[pieces.length - 1];
    const spaced = text.endsWith(" ");
    // Up to a line's worth: past that a fresh piece, which layout joins too,
    // so one piece is never a string built from millions of tiny parts.
    if (last && last.y === y && Math.abs(last.x + last.width - x) < 1e-6 && !last.spaced
      && last.text.length < 2_000) {
      last.text += text;
      last.width += width;
      last.spaced = spaced;
    } else if (pieces.length < MAX_PIECES_PER_PAGE) {
      pieces.push({ x, y, text, width, spaced });
    }
    tm = multiply([1, 0, 0, 1, advance, 0], tm);
  };

  const num = (v: PdfValue | undefined): number => (typeof v === "number" ? v : 0);

  const drawForm = (name: string): void => {
    if (depth >= MAX_FORM_DEPTH || budget.forms >= MAX_FORMS_PER_PAGE) return;
    const xobjects = dictGet(doc, resources, "XObject");
    if (!isDict(xobjects)) return;
    const form = resolve(doc, xobjects.get(name) ?? null);
    if (!isStream(form)) return;
    const subtype = dictGet(doc, form.dict, "Subtype");
    if (!isName(subtype) || subtype.name !== "Form") return; // an image has no text
    budget.forms++;
    const matrix = dictGet(doc, form.dict, "Matrix");
    const formMatrix = Array.isArray(matrix) && matrix.length === 6 ? matrix.map((v) => num(resolve(doc, v))) : IDENTITY;
    const own = dictGet(doc, form.dict, "Resources");
    extractPieces(
      doc, decodeStream(doc, form), isDict(own) ? own : resources,
      multiply(formMatrix, ctm), pieces, budget, depth + 1,
    );
  };

  for (;;) {
    lexer.skipSpace();
    if (lexer.pos >= content.length) break;

    const b = content[lexer.pos]!;
    const isOperand = b === 0x2f || b === 0x28 || b === 0x5b || b === 0x3c ||
      (b >= 0x30 && b <= 0x39) || b === 0x2b || b === 0x2d || b === 0x2e;

    if (isOperand) {
      const before = lexer.pos;
      // IMPORT-6 · No operator takes more than a handful of operands; a
      // stream of millions with no operator between them is not text, and
      // kept, 27 KB of PDF asked for half a gigabyte.
      if (stack.length >= 1024) stack.length = 0;
      stack.push(lexer.parseValue());
      if (lexer.pos === before) lexer.pos++;
      continue;
    }

    const op = lexer.takeKeyword();
    if (op === "") { lexer.pos++; continue; }

    switch (op) {
      case "q": ctmStack.push(ctm); break;
      case "Q": ctm = ctmStack.pop() ?? ctm; break;
      case "cm": {
        const m = stack.slice(-6).map(num);
        if (m.length === 6) ctm = multiply(m, ctm);
        break;
      }
      case "Do": {
        const name = stack[stack.length - 1];
        if (isName(name)) drawForm(name.name);
        break;
      }
      case "BT":
        tm = [1, 0, 0, 1, 0, 0];
        tlm = tm;
        break;
      case "Tf": {
        fontSize = num(stack[stack.length - 1]);
        const name = stack[stack.length - 2];
        if (isName(name)) encoding = encodingFor(doc, dictGet(doc, fonts, name.name));
        break;
      }
      case "Td": {
        tlm = multiply([1, 0, 0, 1, num(stack[stack.length - 2]), num(stack[stack.length - 1])], tlm);
        tm = tlm;
        break;
      }
      case "TD": {
        leading = -num(stack[stack.length - 1]);
        tlm = multiply([1, 0, 0, 1, num(stack[stack.length - 2]), num(stack[stack.length - 1])], tlm);
        tm = tlm;
        break;
      }
      case "Tm": {
        tlm = [
          num(stack[stack.length - 6]), num(stack[stack.length - 5]),
          num(stack[stack.length - 4]), num(stack[stack.length - 3]),
          num(stack[stack.length - 2]), num(stack[stack.length - 1]),
        ];
        tm = tlm;
        break;
      }
      case "T*":
        tlm = multiply([1, 0, 0, 1, 0, -leading], tlm);
        tm = tlm;
        break;
      case "TL": leading = num(stack[stack.length - 1]); break;
      case "Tc": charSpacing = num(stack[stack.length - 1]); break;
      case "Tw": wordSpacing = num(stack[stack.length - 1]); break;
      case "Tz": horizontalScale = num(stack[stack.length - 1]) / 100; break;
      case "Tj":
      case "'":
      case '"': {
        if (op !== "Tj") {
          tlm = multiply([1, 0, 0, 1, 0, -leading], tlm);
          tm = tlm;
        }
        const s = stack[stack.length - 1];
        if (isBytes(s)) show(s);
        break;
      }
      case "TJ": {
        const array = stack[stack.length - 1];
        if (Array.isArray(array)) {
          for (const item of array) {
            if (isBytes(item)) show(item);
            else if (typeof item === "number") {
              // A large negative adjustment is how generators draw a space.
              const shift = (-item / 1000) * fontSize * horizontalScale;
              tm = multiply([1, 0, 0, 1, shift, 0], tm);
            }
          }
        }
        break;
      }
      default:
        break;
    }
    stack.length = 0;
  }
}

/**
 * Rebuild lines from positioned pieces.
 *
 * Pieces within 2 units vertically are the same line — generators nudge
 * baselines by fractions of a point constantly.
 *
 * Horizontally, each piece is placed at the **column its x-position implies**,
 * padded with spaces, rather than separated by a fixed gap. That costs a little
 * arithmetic and buys the one thing a fixed separator cannot: a table whose
 * columns still line up vertically. A statement row where the deposit column
 * is empty is indistinguishable from one where the withdrawal column is empty
 * unless the surviving figure is still sitting under its own heading — see
 * `readHeader` in `import/pdf-statements.ts`, which is what reads them.
 */
const MAX_COLUMN = 1000;

function layout(pieces: Piece[]): string {
  if (pieces.length === 0) return "";

  // How wide one character is, in text-space units. Taken from the pieces
  // themselves rather than assumed, because font size varies down the page and
  // a fixed guess would drift columns apart by the bottom of a statement.
  const widths = pieces
    .filter((p) => p.text.length > 0 && p.width > 0)
    .map((p) => p.width / p.text.length)
    .sort((a, b) => a - b);
  const charWidth = widths.length > 0 ? widths[Math.floor(widths.length / 2)]! : 5;

  // A loop, not Math.min(...): spread over a long page overflows the stack.
  let left = Infinity;
  for (const p of pieces) if (p.x < left) left = p.x;

  const lines: Piece[][] = [];
  for (const piece of [...pieces].sort((a, b) => b.y - a.y || a.x - b.x)) {
    const line = lines[lines.length - 1];
    if (line && Math.abs(line[0]!.y - piece.y) <= 2) line.push(piece);
    else lines.push([piece]);
  }

  return lines
    .map((line) => {
      line.sort((a, b) => a.x - b.x);
      let out = "";
      let end = -Infinity;
      let endsInSpace = false;
      for (const piece of line) {
        // No real page is wider than MAX_COLUMN characters. A piece placed
        // millions of units out would otherwise be padded with that many
        // spaces — gigabytes of string from a few bytes of PDF.
        const column = Math.min(MAX_COLUMN, Math.max(0, Math.round((piece.x - left) / charWidth)));
        // A piece that starts where the last one ended is the same word, set
        // glyph by glyph or kerned: "MO" + "TILAL" is MOTILAL, not "MO TILAL".
        // The last character is remembered, not read back: reading a string
        // still being built copies all of it, once per piece.
        const continues = Math.abs(piece.x - end) < charWidth * 0.2 && !endsInSpace;
        if (!continues) {
          if (column > out.length) out += " ".repeat(column - out.length);
          // Never let padding swallow a piece: two adjacent words keep one
          // space between them even if their computed columns collide.
          else if (out.length > 0 && !endsInSpace) out += " ";
        }
        out += piece.text;
        end = piece.x + piece.width;
        // A piece is never empty: `show` drops those.
        endsInSpace = piece.text.endsWith(" ");
      }
      // trimEnd, not /[ \t]+$/: the regex restarts at every space run on the
      // line, which is quadratic on a wide page and took 30s on one statement.
      return out.trimEnd();
    })
    .filter((l) => l.trim() !== "")
    .join("\n");
}
