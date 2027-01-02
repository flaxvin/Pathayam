/**
 * A PDF object reader, sized for one job: opening a CDSL CAS.
 *
 * This is not a general PDF library and does not try to be. It reads the
 * subset of PDF 1.7 that registrar-generated statements actually use —
 * dictionaries, arrays, names, strings, numbers, references, and Flate
 * streams — and gives up loudly on anything else rather than guessing.
 *
 * Two deliberate simplifications:
 *
 *   · The cross-reference table is not followed. Instead every `N G obj` in
 *     the file is scanned for directly. Statement PDFs are small, and a
 *     linear scan is immune to the broken xref offsets that generators
 *     regularly emit — which is the single most common reason a real file
 *     fails to open.
 *   · Object streams (`/Type /ObjStm`) are expanded after the first pass,
 *     because compressed-object files put the page tree inside them.
 */

import { inflateSync } from "node:zlib";

export type PdfName = { name: string };
export type PdfRef = { num: number; gen: number };
export type PdfDict = Map<string, PdfValue>;
export type PdfStream = { dict: PdfDict; raw: Uint8Array };
export type PdfValue =
  | null
  | boolean
  | number
  | Uint8Array // strings, kept as bytes: they may be encrypted
  | PdfName
  | PdfRef
  | PdfValue[]
  | PdfDict
  | PdfStream;

export function isName(v: PdfValue | undefined): v is PdfName {
  return typeof v === "object" && v !== null && "name" in v;
}
export function isRef(v: PdfValue | undefined): v is PdfRef {
  return typeof v === "object" && v !== null && "num" in v && "gen" in v;
}
export function isDict(v: PdfValue | undefined): v is PdfDict {
  return v instanceof Map;
}
export function isStream(v: PdfValue | undefined): v is PdfStream {
  return typeof v === "object" && v !== null && "raw" in v && "dict" in v;
}
export function isBytes(v: PdfValue | undefined): v is Uint8Array {
  return v instanceof Uint8Array;
}

const SPACE = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);
const DELIM = new Set([0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25]);

function isRegular(b: number): boolean {
  return !SPACE.has(b) && !DELIM.has(b);
}

/**
 * How deep arrays and dictionaries may nest. A statement's deepest structure —
 * a page tree's kids inside a resource dictionary — is a handful of levels; the
 * limit is there so a hostile file of nothing but `[` is refused by name rather
 * than overflowing the stack.
 */
export const MAX_NESTING = 256;

/** A file nested past `MAX_NESTING`. Its message is fit to show. */
export class PdfTooDeep extends Error {
  constructor() {
    super(
      `It nests its structure more than ${MAX_NESTING} levels deep, ` +
      "which no statement does, so it was not read.",
    );
    this.name = "PdfTooDeep";
  }
}

/** A cursor over the file's bytes. One instance per parse; not reentrant. */
export class Lexer {
  readonly bytes: Uint8Array;
  pos = 0;
  private depth = 0;
  /** A stream was read that has no `endstream`: it ran to the end of the bytes. */
  unterminated = false;

  constructor(bytes: Uint8Array, pos = 0) {
    this.bytes = bytes;
    this.pos = pos;
  }

  private at(offset = 0): number {
    return this.bytes[this.pos + offset] ?? -1;
  }

  skipSpace(): void {
    for (;;) {
      while (SPACE.has(this.at())) this.pos++;
      // Comments run to end of line and are whitespace for our purposes.
      if (this.at() === 0x25) {
        while (this.pos < this.bytes.length && this.at() !== 0x0a && this.at() !== 0x0d) {
          this.pos++;
        }
        continue;
      }
      return;
    }
  }

  /** The next regular-character run, without consuming delimiters. */
  peekKeyword(): string {
    const save = this.pos;
    this.skipSpace();
    let end = this.pos;
    while (end < this.bytes.length && isRegular(this.bytes[end]!)) end++;
    const word = latin1(this.bytes.subarray(this.pos, end));
    this.pos = save;
    return word;
  }

  takeKeyword(): string {
    this.skipSpace();
    const start = this.pos;
    while (this.pos < this.bytes.length && isRegular(this.bytes[this.pos]!)) this.pos++;
    return latin1(this.bytes.subarray(start, this.pos));
  }

  parseValue(): PdfValue {
    this.skipSpace();
    const b = this.at();

    if (b === 0x2f) return this.parseName();
    if (b === 0x28) return this.parseLiteralString();
    if (b === 0x5b) return this.nested(() => this.parseArray());
    if (b === 0x3c) {
      return this.at(1) === 0x3c
        ? this.nested(() => this.parseDictOrStream())
        : this.parseHexString();
    }
    if (b === 0x5d || b === 0x3e) {
      // A stray closer: let the caller's loop see it.
      return null;
    }

    const word = this.peekKeyword();
    if (word === "true") { this.pos += 4; return true; }
    if (word === "false") { this.pos += 5; return false; }
    if (word === "null") { this.pos += 4; return null; }
    if (word === "") { this.pos++; return null; }

    return this.parseNumberOrRef();
  }

  private nested<T>(read: () => T): T {
    if (this.depth >= MAX_NESTING) throw new PdfTooDeep();
    this.depth++;
    try {
      return read();
    } finally {
      this.depth--;
    }
  }

  private parseName(): PdfName {
    this.pos++; // '/'
    let out = "";
    while (this.pos < this.bytes.length && isRegular(this.bytes[this.pos]!)) {
      let c = this.bytes[this.pos]!;
      if (c === 0x23 && this.pos + 2 < this.bytes.length) {
        const h = parseInt(latin1(this.bytes.subarray(this.pos + 1, this.pos + 3)), 16);
        if (!Number.isNaN(h)) {
          c = h;
          this.pos += 2;
        }
      }
      out += String.fromCharCode(c);
      this.pos++;
    }
    return { name: out };
  }

  private parseNumberOrRef(): PdfValue {
    const first = this.takeKeyword();
    const value = Number(first);
    if (Number.isNaN(value)) return null;

    // `12 0 R` is a reference; `12 0` followed by anything else is two numbers,
    // and the second one belongs to whoever asked next.
    if (Number.isInteger(value) && value >= 0) {
      const save = this.pos;
      this.skipSpace();
      const genStart = this.pos;
      const gen = this.takeKeyword();
      if (/^\d+$/.test(gen)) {
        this.skipSpace();
        if (this.peekKeyword() === "R") {
          this.takeKeyword();
          return { num: value, gen: Number(gen) };
        }
      }
      this.pos = genStart === this.pos ? save : save;
    }
    return value;
  }

  private parseArray(): PdfValue[] {
    this.pos++; // '['
    const out: PdfValue[] = [];
    for (;;) {
      this.skipSpace();
      if (this.pos >= this.bytes.length) break;
      if (this.at() === 0x5d) { this.pos++; break; }
      const before = this.pos;
      out.push(this.parseValue());
      if (this.pos === before) { this.pos++; } // never spin
    }
    return out;
  }

  private parseDictOrStream(): PdfDict | PdfStream {
    this.pos += 2; // '<<'
    const dict: PdfDict = new Map();
    for (;;) {
      this.skipSpace();
      if (this.pos >= this.bytes.length) break;
      if (this.at() === 0x3e && this.at(1) === 0x3e) { this.pos += 2; break; }
      if (this.at() !== 0x2f) {
        // Junk where a key should be. Step over it rather than aborting the
        // whole document for one malformed entry.
        this.pos++;
        continue;
      }
      const key = this.parseName().name;
      dict.set(key, this.parseValue());
    }

    this.skipSpace();
    if (this.peekKeyword() === "stream") {
      this.takeKeyword();
      // The spec requires CRLF or LF after the keyword, never CR alone.
      if (this.at() === 0x0d) this.pos++;
      if (this.at() === 0x0a) this.pos++;

      const start = this.pos;
      const declared = dict.get("Length");
      let end = typeof declared === "number" ? start + declared : -1;

      // A wrong /Length is common enough that it must not be fatal: fall back
      // to searching for the terminator.
      if (end < start || end > this.bytes.length || !endsStreamAt(this.bytes, end)) {
        end = findEndstream(this.bytes, start);
      }

      this.pos = end;
      this.skipSpace();
      if (this.peekKeyword() === "endstream") this.takeKeyword();
      // Read to the end of what there was: the file stops inside this stream.
      else this.unterminated = true;
      return { dict, raw: this.bytes.subarray(start, end) };
    }

    return dict;
  }

  private parseLiteralString(): Uint8Array {
    this.pos++; // '('
    const out: number[] = [];
    let depth = 1;
    while (this.pos < this.bytes.length) {
      const c = this.bytes[this.pos++]!;
      if (c === 0x5c) {
        const e = this.bytes[this.pos++]!;
        switch (e) {
          case 0x6e: out.push(0x0a); break;
          case 0x72: out.push(0x0d); break;
          case 0x74: out.push(0x09); break;
          case 0x62: out.push(0x08); break;
          case 0x66: out.push(0x0c); break;
          case 0x0a: break;
          case 0x0d: if (this.bytes[this.pos] === 0x0a) this.pos++; break;
          default:
            if (e >= 0x30 && e <= 0x37) {
              let oct = e - 0x30;
              for (let i = 0; i < 2; i++) {
                const n = this.bytes[this.pos];
                if (n === undefined || n < 0x30 || n > 0x37) break;
                oct = oct * 8 + (n - 0x30);
                this.pos++;
              }
              out.push(oct & 0xff);
            } else {
              out.push(e);
            }
        }
        continue;
      }
      if (c === 0x28) depth++;
      if (c === 0x29) { depth--; if (depth === 0) break; }
      out.push(c);
    }
    return new Uint8Array(out);
  }

  private parseHexString(): Uint8Array {
    this.pos++; // '<'
    let digits = "";
    while (this.pos < this.bytes.length && this.bytes[this.pos] !== 0x3e) {
      const c = String.fromCharCode(this.bytes[this.pos]!);
      if (/[0-9a-fA-F]/.test(c)) digits += c;
      this.pos++;
    }
    this.pos++; // '>'
    if (digits.length % 2 === 1) digits += "0";
    const out = new Uint8Array(digits.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(digits.slice(i * 2, i * 2 + 2), 16);
    return out;
  }
}

function endsStreamAt(bytes: Uint8Array, end: number): boolean {
  const window = latin1(bytes.subarray(end, end + 20));
  return /^\s*endstream/.test(window);
}

/**
 * The last search for `endstream` in a file: from where, and the first one
 * found at or after it (-1 for none).
 *
 * Objects are read front to back, so a search starting between those two
 * points has the same answer. Without it, every stream missing its terminator
 * searched the rest of the file again — the square of the file's size, and a
 * few hundred kilobytes of unterminated streams held the server for minutes.
 */
const lastEndstream = new WeakMap<Uint8Array, { from: number; at: number }>();

function findEndstream(bytes: Uint8Array, start: number): number {
  const needle = "endstream";
  const known = lastEndstream.get(bytes);
  let found = -1;
  if (known && start >= known.from && (known.at === -1 || start <= known.at)) {
    found = known.at;
  } else {
    for (let i = start; i < bytes.length - needle.length; i++) {
      if (bytes[i] !== 0x65) continue;
      if (latin1(bytes.subarray(i, i + needle.length)) !== needle) continue;
      found = i;
      break;
    }
    lastEndstream.set(bytes, { from: start, at: found });
  }
  if (found < 0) return bytes.length;
  // Trim the EOL that precedes the keyword; it is not stream data.
  let end = found;
  if (end > start && bytes[end - 1] === 0x0a) end--;
  if (end > start && bytes[end - 1] === 0x0d) end--;
  return end;
}

export function latin1(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += String.fromCharCode(b);
  return out;
}

// ---------------------------------------------------------------------------
// The document
// ---------------------------------------------------------------------------

export interface PdfDocument {
  objects: Map<number, PdfValue>;
  /**
   * The generation each object in `objects` was read with, where it is not
   * 0. An incrementally updated file can reuse a number at a higher
   * generation, and decryption keys every object by both.
   */
  generations?: Map<number, number>;
  trailer: PdfDict;
  /** The raw bytes, kept because decryption needs the file's /ID. */
  bytes: Uint8Array;
  /**
   * 01-01-2027 · The file looks cut short: no `%%EOF` after its last object,
   * a stream with no `endstream`, or (found when the pages are read, see
   * `text.ts`) a page or a page's content that is referred to and is not in
   * the file. What can still be reached is read all the same, as before: an
   * interrupted download of a two-page statement gave its first page's rows
   * and nothing said the second page was gone.
   */
  cutShort?: boolean;
}

/**
 * Read every `N G obj` in the file directly, ignoring the cross-reference
 * table. See the note at the top: broken xref offsets are the usual reason a
 * real statement will not open, and there is nothing here worth the risk.
 */
export function readDocument(bytes: Uint8Array): PdfDocument {
  const objects = new Map<number, PdfValue>();
  const generations = new Map<number, number>();
  const text = latin1(bytes);

  /*
   * IMPORT-5 · Each object is read no further than its own "endobj", and an
   * "obj" inside what was just read is not read again. Every match used to be
   * parsed from where it stood, and an unclosed string runs to the end of the
   * file: "1 0 obj (" repeated read the rest of the file once per repeat, and
   * 112 KB held the server for 18 seconds.
   */
  let endobjFrom = -1;
  let endobjAt = -1;
  const endOfObject = (from: number): number => {
    if (endobjFrom < 0 || from < endobjFrom || (endobjAt !== -1 && from > endobjAt)) {
      endobjFrom = from;
      endobjAt = text.indexOf("endobj", from);
    }
    return endobjAt === -1 ? bytes.length : endobjAt;
  };

  const objRe = /(\d+)\s+(\d+)\s+obj\b/g;
  let m: RegExpExecArray | null;
  let lastObjectAt = -1;
  let unterminated = false;
  while ((m = objRe.exec(text)) !== null) {
    const num = Number(m[1]);
    const gen = Number(m[2]);
    const start = m.index + m[0].length;
    lastObjectAt = m.index;
    const lexer = new Lexer(bytes.subarray(0, endOfObject(start)), start);
    try {
      objects.set(num, lexer.parseValue());
      if (gen === 0) generations.delete(num);
      else generations.set(num, gen);
    } catch {
      // One unreadable object must not cost the whole document.
    }
    if (lexer.unterminated) unterminated = true;
    if (lexer.pos > objRe.lastIndex) objRe.lastIndex = lexer.pos;
  }

  // Trailers accumulate: an incrementally updated file has several, and later
  // ones win. /Encrypt and /Root can live in either.
  const trailer: PdfDict = new Map();
  const trailerRe = /trailer\b/g;
  while ((m = trailerRe.exec(text)) !== null) {
    const lexer = new Lexer(bytes, m.index + m[0].length);
    const parsed = lexer.parseValue();
    if (isDict(parsed)) for (const [k, v] of parsed) trailer.set(k, v);
    if (lexer.pos > trailerRe.lastIndex) trailerRe.lastIndex = lexer.pos;
  }

  // A cross-reference *stream* carries the same keys in its dictionary.
  for (const value of objects.values()) {
    if (!isStream(value)) continue;
    const type = value.dict.get("Type");
    if (isName(type) && type.name === "XRef") {
      for (const [k, v] of value.dict) if (!trailer.has(k)) trailer.set(k, v);
    }
  }

  // Every writer ends the file, and each incremental update of it, with
  // %%EOF; one that stops before the marker after its last object stopped early.
  const cutShort = unterminated || (lastObjectAt >= 0 && text.lastIndexOf("%%EOF") < lastObjectAt);
  return cutShort ? { objects, trailer, bytes, generations, cutShort } : { objects, trailer, bytes, generations };
}

/** Follow a reference, as many times as it takes. */
export function resolve(doc: PdfDocument, value: PdfValue): PdfValue {
  let seen = 0;
  while (isRef(value) && seen++ < 32) {
    value = doc.objects.get(value.num) ?? null;
  }
  return value;
}

export function dictGet(doc: PdfDocument, dict: PdfDict, key: string): PdfValue {
  return resolve(doc, dict.get(key) ?? null);
}

/**
 * Decode a stream's bytes. Only the filters a statement uses are supported;
 * anything else returns the raw bytes, which the text extractor will simply
 * find nothing in — better than throwing on a font file nobody asked for.
 */
export function decodeStream(doc: PdfDocument, stream: PdfStream, data?: Uint8Array): Uint8Array {
  const bytes = decodeUncharged(doc, stream, data);
  // What this document may still decode. Past it, a stream reads as empty —
  // the same answer as one whose compression is broken.
  const remaining = decodeBudget.get(doc) ?? MAX_DECODED_BYTES;
  if (bytes.length > remaining) {
    decodeBudget.set(doc, 0);
    return new Uint8Array(0);
  }
  decodeBudget.set(doc, remaining - bytes.length);
  return bytes;
}

/**
 * How much one document may decode, in all, across every stream it asks for.
 *
 * A statement's content is a few megabytes at most. Flate has no such sense:
 * a stream compressed twice over is a few hundred bytes that inflate to
 * gigabytes, and a page may list the same stream as its contents any number
 * of times. Decoded in full, a file of under a kilobyte held this
 * single-threaded server for minutes and asked it for gigabytes — from an
 * upload, or from an attachment a Gmail fetch picked up unasked. The budget is
 * per document, not per stream, because repetition multiplies any per-stream
 * limit; and it is spent on every decode, filtered or not.
 */
const MAX_DECODED_BYTES = 32 * 1024 * 1024;
const decodeBudget = new WeakMap<PdfDocument, number>();

function decodeUncharged(doc: PdfDocument, stream: PdfStream, data?: Uint8Array): Uint8Array {
  let bytes = data ?? stream.raw;
  const filter = dictGet(doc, stream.dict, "Filter");
  const filters = Array.isArray(filter) ? filter : filter === null ? [] : [filter];

  // IMPORT-1 · Every step is held to what the document has left, not only the
  // end of the chain: ASCII85 turns each "z" into four bytes, so 32 MB of
  // inflated "z"s became 128 million array slots, and a 30 KB upload ran the
  // server out of memory before the budget was ever checked.
  const limit = Math.max(1, decodeBudget.get(doc) ?? MAX_DECODED_BYTES);
  for (const f of filters) {
    if (!isName(f)) continue;
    if (f.name === "FlateDecode" || f.name === "Fl") {
      try {
        // Never inflated past what the document has left to spend.
        bytes = new Uint8Array(inflateSync(Buffer.from(bytes), { maxOutputLength: limit }));
      } catch (error) {
        // Over budget once is over budget for good: the next reference to the
        // same stream must not pay to inflate it all over again.
        if ((error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") decodeBudget.set(doc, 0);
        return new Uint8Array(0);
      }
    } else if (f.name === "ASCIIHexDecode" || f.name === "AHx") {
      bytes = asciiHexDecode(bytes);
    } else if (f.name === "ASCII85Decode" || f.name === "A85") {
      const decoded = ascii85Decode(bytes, limit);
      if (decoded === null) {
        decodeBudget.set(doc, 0);
        return new Uint8Array(0);
      }
      bytes = decoded;
    } else {
      return bytes;
    }
  }

  const parms = dictGet(doc, stream.dict, "DecodeParms");
  const parmDict = isDict(parms) ? parms : Array.isArray(parms) ? parms.map((p) => resolve(doc, p)).find(isDict) : null;
  if (parmDict) {
    const predictor = dictGet(doc, parmDict, "Predictor");
    if (typeof predictor === "number" && predictor >= 10) {
      const columns = dictGet(doc, parmDict, "Columns");
      const colors = dictGet(doc, parmDict, "Colors");
      bytes = undoPngPredictor(
        bytes,
        typeof columns === "number" ? columns : 1,
        typeof colors === "number" ? colors : 1,
      );
    }
  }

  return bytes;
}

function asciiHexDecode(bytes: Uint8Array): Uint8Array {
  // Never longer than half its input, so it needs no budget of its own.
  const out = new Uint8Array(Math.ceil(bytes.length / 2));
  let n = 0;
  let high = -1;
  for (const b of bytes) {
    if (b === 0x3e) break; // '>'
    const v = b >= 0x30 && b <= 0x39 ? b - 0x30
      : b >= 0x41 && b <= 0x46 ? b - 0x37
      : b >= 0x61 && b <= 0x66 ? b - 0x57 : -1;
    if (v < 0) continue;
    if (high < 0) {
      high = v;
    } else {
      out[n++] = (high << 4) | v;
      high = -1;
    }
  }
  if (high >= 0) out[n++] = high << 4;
  return out.subarray(0, n);
}

/** ASCII85 bytes, or null when they decode to more than `limit` bytes. */
function ascii85Decode(bytes: Uint8Array, limit: number): Uint8Array | null {
  let out = new Uint8Array(Math.min(limit, Math.max(16, bytes.length)));
  let n = 0;
  const push = (word: number, count: number): boolean => {
    if (n + count > limit) return false;
    if (n + count > out.length) {
      const grown = new Uint8Array(Math.min(limit, Math.max(out.length * 2, n + count)));
      grown.set(out.subarray(0, n));
      out = grown;
    }
    for (let k = 0; k < count; k++) out[n++] = (word >>> (24 - 8 * k)) & 0xff;
    return true;
  };
  const group: number[] = [];

  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i]!;
    if (c === 0x7e) break; // '~' begins the EOD marker
    if (SPACE.has(c)) continue;

    // 'z' is shorthand for four zero bytes, valid only between groups.
    if (c === 0x7a && group.length === 0) {
      if (!push(0, 4)) return null;
      continue;
    }
    if (c < 0x21 || c > 0x75) continue;

    group.push(c - 0x21);
    if (group.length === 5) {
      let value = 0;
      for (const d of group) value = value * 85 + d;
      if (!push(value >>> 0, 4)) return null;
      group.length = 0;
    }
  }

  // A short final group is padded with 'u', and yields one byte fewer than
  // its length.
  if (group.length > 1) {
    const count = group.length - 1;
    while (group.length < 5) group.push(84);
    let value = 0;
    for (const d of group) value = value * 85 + d;
    if (!push(value >>> 0, count)) return null;
  }

  return out.subarray(0, n);
}

/** PNG predictors, needed for cross-reference streams. */
function undoPngPredictor(bytes: Uint8Array, columns: number, colors: number): Uint8Array {
  const bpp = Math.max(1, Math.floor(colors) || 1);
  const rowLength = Math.max(1, Math.floor(columns) || 1) * bpp;
  // A row wider than the data holds nothing. /Columns 2000000000 used to
  // allocate a row that size before finding out.
  if (rowLength + 1 > bytes.length) return new Uint8Array(0);
  const rows = Math.floor(bytes.length / (rowLength + 1));
  const out = new Uint8Array(rows * rowLength);
  let prev = new Uint8Array(rowLength);

  for (let r = 0; r < rows; r++) {
    const tag = bytes[r * (rowLength + 1)]!;
    const row = bytes.subarray(r * (rowLength + 1) + 1, (r + 1) * (rowLength + 1));
    const cur = new Uint8Array(rowLength);

    for (let i = 0; i < rowLength; i++) {
      const raw = row[i] ?? 0;
      const left = i >= bpp ? cur[i - bpp]! : 0;
      const up = prev[i]!;
      const upLeft = i >= bpp ? prev[i - bpp]! : 0;
      switch (tag) {
        case 0: cur[i] = raw; break;
        case 1: cur[i] = (raw + left) & 0xff; break;
        case 2: cur[i] = (raw + up) & 0xff; break;
        case 3: cur[i] = (raw + ((left + up) >> 1)) & 0xff; break;
        case 4: {
          const p = left + up - upLeft;
          const pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - upLeft);
          cur[i] = (raw + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft)) & 0xff;
          break;
        }
        default: cur[i] = raw;
      }
    }
    out.set(cur, r * rowLength);
    prev = cur;
  }
  return out;
}

/**
 * Expand `/Type /ObjStm` containers into the object map.
 *
 * Called after decryption, because in an encrypted document the container's
 * bytes are encrypted but the objects inside it are not — they inherit the
 * container's protection and must not be decrypted a second time.
 */
export function expandObjectStreams(doc: PdfDocument): void {
  for (const [, value] of [...doc.objects]) {
    if (!isStream(value)) continue;
    const type = value.dict.get("Type");
    if (!isName(type) || type.name !== "ObjStm") continue;

    const data = decodeStream(doc, value);
    const n = dictGet(doc, value.dict, "N");
    const first = dictGet(doc, value.dict, "First");
    if (typeof n !== "number" || typeof first !== "number") continue;

    const header = latin1(data.subarray(0, first)).trim().split(/\s+/).map(Number);
    for (let i = 0; i < n; i++) {
      const num = header[i * 2];
      const offset = header[i * 2 + 1];
      if (num === undefined || offset === undefined) break;
      // A directly stored object wins: it is the newer revision.
      if (doc.objects.has(num)) continue;
      try {
        doc.objects.set(num, new Lexer(data, first + offset).parseValue());
      } catch {
        /* skip */
      }
    }
  }
}
