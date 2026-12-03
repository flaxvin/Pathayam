/**
 * td-12-01 P-D · The streamed export is the same text as the one-string export.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { prettyJsonChunks, batched } from "./json-stream.ts";

const pretty = (value: unknown, depth?: number, size?: number) =>
  [...batched(prettyJsonChunks(value, depth), size)].join("");

const samples: unknown[] = [
  {},
  [],
  null,
  "plain",
  42,
  { a: [], b: {}, c: null, d: undefined, e: () => 1, f: [undefined, () => 1, Symbol("s")] },
  { when: new Date("2026-12-02T01:02:03Z"), nested: { deeper: { deepest: [1, { x: "y\nz" }] } } },
  { data: { transactions: [{ id: "t1", memo: "line one\nline two \"quoted\" ₹ മ", amount: -1234 }, { id: "t2", memo: null }], empty: [] } },
  [[[["four levels"]]], { k: [1, 2, { three: [3] }] }],
  { "key with \"quotes\"": 1, " ": " " },
];

test("each sample reads exactly as JSON.stringify(value, null, 2), at every depth", () => {
  for (const value of samples) {
    for (const depth of [0, 1, 2, 3, 6]) {
      for (const size of [1, 7, 65536]) {
        assert.equal(pretty(value, depth, size), JSON.stringify(value, null, 2), JSON.stringify({ value, depth, size }));
      }
    }
  }
});

test("a top-level value JSON leaves out gives no text", () => {
  assert.equal(pretty(undefined), "");
});

test("pieces are batched to about the size asked for", () => {
  const rows = Array.from({ length: 5000 }, (_, i) => ({ id: `row-${i}`, amount: i }));
  const pieces = [...batched(prettyJsonChunks({ data: { rows } }), 16 * 1024)];
  assert.ok(pieces.length > 5 && pieces.length < 50, `${pieces.length} pieces`);
  assert.equal(pieces.join(""), JSON.stringify({ data: { rows } }, null, 2));
});
