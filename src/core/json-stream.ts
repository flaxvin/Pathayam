/**
 * td-12-01 P-D · JSON.stringify(value, null, 2), a piece at a time.
 *
 * The member's export of a large household is tens of megabytes of indented
 * JSON. Built as one string it sat in memory twice over (the string, then the
 * bytes written from it) on top of the rows themselves: at 55,000 transactions
 * the server went from about 340 MB to nearly 900 MB, on a 512 MB machine.
 *
 * prettyJsonChunks yields the same text JSON.stringify(value, null, 2) gives,
 * byte for byte, as a run of small strings: objects and arrays are walked, and
 * anything `depth` levels down (a table's row, typically) is stringified whole.
 * A string in JSON never holds a raw newline, so re-indenting a nested
 * stringify is a matter of putting the indent after each newline.
 */

const INDENT = "  ";

/** Mirrors JSON.stringify's SerializeJSONProperty step for a value under `key`. */
function prepared(key: string, value: unknown): unknown {
  if (value !== null && (typeof value === "object" || typeof value === "bigint")) {
    const toJSON = (value as { toJSON?: unknown }).toJSON;
    if (typeof toJSON === "function") return toJSON.call(value, key);
  }
  return value;
}

function isContainer(value: unknown): value is object {
  return value !== null && typeof value === "object"
    && !(value instanceof Number) && !(value instanceof String) && !(value instanceof Boolean);
}

/** One leaf, as it would appear at this indent; undefined when JSON leaves it out. */
function leaf(value: unknown, indent: string): string | undefined {
  const text = JSON.stringify(value, null, 2) as string | undefined;
  if (text === undefined) return undefined;
  return indent && text.includes("\n") ? text.replace(/\n/g, `\n${indent}`) : text;
}

function* walk(value: unknown, indent: string, depth: number): Generator<string> {
  if (!isContainer(value) || depth <= 0) {
    yield leaf(value, indent) ?? "null";
    return;
  }
  const inner = indent + INDENT;
  if (Array.isArray(value)) {
    if (value.length === 0) { yield "[]"; return; }
    yield "[\n";
    for (let i = 0; i < value.length; i++) {
      yield i === 0 ? inner : `,\n${inner}`;
      const v = prepared(String(i), value[i]);
      if (v === undefined || typeof v === "function" || typeof v === "symbol") yield "null";
      else yield* walk(v, inner, depth - 1);
    }
    yield `\n${indent}]`;
    return;
  }
  let first = true;
  for (const key of Object.keys(value)) {
    const v = prepared(key, (value as Record<string, unknown>)[key]);
    if (v === undefined || typeof v === "function" || typeof v === "symbol") continue;
    yield `${first ? "{\n" : ",\n"}${inner}${JSON.stringify(key)}: `;
    first = false;
    yield* walk(v, inner, depth - 1);
  }
  yield first ? "{}" : `\n${indent}}`;
}

/**
 * The pieces of JSON.stringify(value, null, 2). `depth` is how many levels of
 * objects and arrays are walked before a value is stringified whole; for an
 * export, 3 reaches each row (document → data → table → row).
 */
export function* prettyJsonChunks(value: unknown, depth = 3): Generator<string> {
  const top = prepared("", value);
  if (top === undefined || typeof top === "function" || typeof top === "symbol") return;
  yield* walk(top, "", depth);
}

/**
 * Groups small pieces into writes of about `size` characters, so a stream of
 * rows is a few hundred writes rather than a few hundred thousand.
 */
export function* batched(chunks: Iterable<string>, size = 64 * 1024): Generator<string> {
  let buffer: string[] = [];
  let length = 0;
  for (const chunk of chunks) {
    buffer.push(chunk);
    length += chunk.length;
    if (length >= size) {
      yield buffer.join("");
      buffer = [];
      length = 0;
    }
  }
  if (length > 0) yield buffer.join("");
}
