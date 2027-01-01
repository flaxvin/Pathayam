/**
 * 01-01-2027 · A statement PDF that stops early says so.
 *
 * The reader scans a file for its objects and needs neither the cross-
 * reference table nor the end marker, and a stream with no `endstream` is
 * read to the end of the file. So a download that was interrupted, or an
 * attachment that was clipped, imported the rows it could still reach with no
 * word: a two-page statement cut before its second page gave two of four
 * rows, no row errors and nothing to reconcile against.
 *
 * The rows are still read. The parse now carries `cutShort`, and the import
 * screens say "This file looks cut short, so rows may be missing".
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { parseStatementPdf, CUT_SHORT_NOTE } from "./pdf-statements.ts";
import { readStatementPdf } from "./pdf-read.ts";
import { readDocument, expandObjectStreams } from "../pdf/objects.ts";
import { decryptDocument, isEncrypted } from "../pdf/decrypt.ts";
import { extractText } from "../pdf/text.ts";
import { STATEMENTS, STATEMENT_PASSWORD, SBI_CARD_PASSWORD, HSBC_CARD_PASSWORD } from "./statements.test-data.ts";
import { FIXTURES, CAS_PASSWORD } from "../pdf/fixtures.test-data.ts";
import { twoPageStatement } from "./statement-cut-short.test-data.ts";

const ascii = (text: string) => new TextEncoder().encode(text);
const joined = (a: Uint8Array, b: Uint8Array) => new Uint8Array([...a, ...b]);

describe("01-01-2027 · a statement PDF cut short", () => {
  const file = twoPageStatement();

  test("the whole file reads four rows, reconciles and is not flagged", () => {
    const parse = parseStatementPdf(file.bytes, "");
    assert.deepEqual(parse.records.map((r) => r.amount), [-45_000, 8_500_000, -1_000_000, -123_450]);
    assert.equal(parse.reconciliation?.ok, true);
    assert.equal(parse.cutShort, undefined);
  });

  test("cut before the second page's content: two rows, and flagged", () => {
    const parse = parseStatementPdf(file.bytes.subarray(0, file.pageTwoContentAt), "");
    assert.deepEqual(parse.records.map((r) => r.amount), [-45_000, 8_500_000]);
    assert.deepEqual(parse.errors, []);
    assert.equal(parse.cutShort, true);
  });

  test("cut inside the second page's stream: three rows, and flagged", () => {
    const parse = parseStatementPdf(file.bytes.subarray(0, file.insidePageTwoAt), "");
    assert.deepEqual(parse.records.map((r) => r.amount), [-45_000, 8_500_000, -1_000_000]);
    assert.equal(parse.cutShort, true);
  });

  test("each sign on its own: no %%EOF, a page's content missing, a stream with no endstream", () => {
    // Every object is there; only the tail is gone.
    const noEnd = parseStatementPdf(file.bytes.subarray(0, file.xrefAt), "");
    assert.equal(noEnd.records.length, 4);
    assert.equal(noEnd.cutShort, true);
    // The end marker is there (a file put back together), the page's content is not.
    const tail = file.bytes.subarray(file.xrefAt);
    assert.equal(parseStatementPdf(joined(file.bytes.subarray(0, file.pageTwoContentAt), tail), "").cutShort, true);
    // The end marker is there, the stream never closes.
    assert.equal(parseStatementPdf(joined(file.bytes.subarray(0, file.insidePageTwoAt), ascii("\n%%EOF\n")), "").cutShort, true);
  });

  test("the reader the upload uses carries the flag across its worker", async () => {
    const cut = await readStatementPdf(file.bytes.subarray(0, file.pageTwoContentAt), [""]);
    assert.equal(cut?.parse.cutShort, true);
    const whole = await readStatementPdf(file.bytes, [""]);
    assert.equal(whole?.parse.cutShort, undefined);
  });

  test("bytes after the end marker, and a file updated in place, are not cut short", () => {
    assert.equal(parseStatementPdf(joined(file.bytes, ascii("\r\n\r\n")), "").cutShort, undefined);
    const updated = joined(file.bytes, ascii(
      "8 0 obj\n<< /Producer (ZZ) >>\nendobj\nxref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 9 /Root 1 0 R >>\nstartxref\n0\n%%EOF\n",
    ));
    assert.equal(parseStatementPdf(updated, "").cutShort, undefined);
  });

  test("none of the repo's own PDF fixtures looks cut short", () => {
    const passwords: Record<string, string> = {
      hdfcEncrypted: STATEMENT_PASSWORD, sbiCardEncrypted: SBI_CARD_PASSWORD, hsbcCardEncrypted: HSBC_CARD_PASSWORD,
    };
    for (const [name, bytes] of Object.entries(STATEMENTS)) {
      assert.equal(parseStatementPdf(bytes, passwords[name] ?? "").cutShort, undefined, name);
    }
    for (const [name, bytes] of Object.entries(FIXTURES)) {
      const doc = readDocument(bytes);
      if (isEncrypted(doc)) decryptDocument(doc, CAS_PASSWORD);
      expandObjectStreams(doc);
      extractText(doc);
      assert.equal(doc.cutShort, undefined, name);
    }
  });

  test("the note says what to do", () => {
    assert.match(CUT_SHORT_NOTE, /^This file looks cut short, so rows may be missing/);
  });
});
