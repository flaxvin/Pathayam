/**
 * IMP-6 · The CSV form's "or upload it" had no file input behind it.
 *
 * The label promised an upload and the form had only a textarea, so an
 * Excel "Unicode text" export (UTF-16) could never arrive at all. A file now
 * goes in as bytes and is decoded here by its byte-order mark — UTF-8,
 * UTF-16LE, UTF-16BE — or as UTF-8 when it has none, with a note when some
 * of it was not UTF-8. Pasting still works, and the form still posts as an
 * ordinary multipart form without any script.
 */

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Actor } from "../core/events.ts";
import type { DB } from "../db/db.ts";
import { queryAll } from "../db/db.ts";
import { createAccount } from "../domain/accounts.ts";
import { decodeCsvBytes, whyNotCsv } from "../import/csv.ts";
import { startTestApp, seedMember, freshDb, type TestApp } from "./harness.test-data.ts";

const CSV = "Date,Narration,Amount\n02-09-2026,CAFÉ KOCHI,-100.00\n";

function utf16(text: string, order: "le" | "be"): Uint8Array {
  const out = new Uint8Array(2 + text.length * 2);
  out.set(order === "le" ? [0xff, 0xfe] : [0xfe, 0xff], 0);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const [hi, lo] = [code >> 8, code & 0xff];
    out.set(order === "le" ? [lo, hi] : [hi, lo], 2 + i * 2);
  }
  return out;
}

describe("decodeCsvBytes", () => {
  test("a UTF-8 BOM is read as UTF-8 and the mark dropped", () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(CSV)]);
    const out = decodeCsvBytes(bytes);
    assert.equal(out.text, CSV);
    assert.equal(out.encoding, "UTF-8");
    assert.equal(out.fellBack, false);
  });

  test("UTF-16 little- and big-endian are read by their marks", () => {
    for (const order of ["le", "be"] as const) {
      const out = decodeCsvBytes(utf16(CSV, order));
      assert.equal(out.text, CSV, order);
      assert.equal(out.encoding, order === "le" ? "UTF-16LE" : "UTF-16BE");
      assert.equal(out.fellBack, false);
    }
  });

  test("no mark is UTF-8; bytes that are not UTF-8 are replaced and say so", () => {
    assert.deepEqual(decodeCsvBytes(new TextEncoder().encode(CSV)),
      { text: CSV, encoding: "UTF-8", fellBack: false });
    // "CAFÉ" as Windows-1252: 0xC9 is not valid UTF-8 on its own.
    const cp1252 = new Uint8Array([...new TextEncoder().encode("CAF"), 0xc9, 0x0a]);
    const out = decodeCsvBytes(cp1252);
    assert.equal(out.encoding, "UTF-8");
    assert.equal(out.fellBack, true);
    assert.equal(out.text, "CAF�\n");
  });
});

describe("the CSV form takes a file", () => {
  let db: DB;
  let app: TestApp;
  let account: string;

  before(async () => {
    db = freshDb();
    seedMember(db, "m", "Ravi");
    const ravi: Actor = { memberId: "m", source: "ui" };
    account = createAccount(db, ravi, {
      name: "Ravi's savings", kind: "budget", subtype: "savings", openingDate: "2026-08-01",
    }).id;
    app = await startTestApp(db, { memberId: "m" });
  });
  after(async () => {
    await app.close();
  });

  async function upload(bytes: Uint8Array, name: string, extra: Record<string, string> = {}) {
    const form = new FormData();
    form.set("account_id", account);
    form.set("csv", "");
    for (const [k, v] of Object.entries(extra)) form.set(k, v);
    form.set("csv_file", new Blob([bytes], { type: "text/csv" }), name);
    return app.get("/import", { method: "POST", body: form, headers: { Origin: app.baseUrl } });
  }

  test("the form has a file input, posted as multipart", async () => {
    const page = await (await app.get("/import")).text();
    assert.match(page, /<form method="post" action="\/import" class="card" enctype="multipart\/form-data">/);
    assert.match(page, /<input[^>]+name="csv_file"[^>]+type="file"/);
  });

  test("a UTF-16 Excel export imports, named after its file", async () => {
    const res = await upload(utf16(CSV, "le"), "hdfc-sept.csv");
    assert.equal(res.status, 303);
    assert.match(decodeURIComponent(res.headers.get("location") ?? ""), /Read 1 rows/);
    const rows = queryAll<{ narration: string; amount: number }>(
      db, `SELECT raw_narration AS narration, amount FROM staged_transactions`);
    assert.deepEqual(rows.map((r) => [r.narration, r.amount]), [["CAFÉ KOCHI", -10000]]);
    const batch = queryAll<{ file_name: string }>(db, `SELECT file_name FROM import_batches`);
    assert.equal(batch.at(-1)!.file_name, "hdfc-sept.csv");
  });

  test("a file that was not UTF-8 still imports, with a note saying so", async () => {
    const bytes = new Uint8Array([
      ...new TextEncoder().encode("Date,Narration,Amount\n03-09-2026,CAF"), 0xc9,
      ...new TextEncoder().encode(" EDAPPALLY,-50.00\n"),
    ]);
    const res = await upload(bytes, "old-export.csv");
    assert.equal(res.status, 303);
    const location = decodeURIComponent(res.headers.get("location") ?? "");
    assert.match(location, /Read 1 rows/);
    assert.match(location, /not UTF-8/);
  });

  test("pasting still works, and an empty form says what is missing", async () => {
    const pasted = await app.post("/import", {
      account_id: account, csv: "Date,Narration,Amount\n04-09-2026,KIRANA,-75.00",
    });
    assert.equal(pasted.status, 303);
    assert.match(decodeURIComponent(pasted.headers.get("location") ?? ""), /Read 1 rows/);

    const empty = await app.post("/import", { account_id: account, csv: "" });
    assert.equal(empty.status, 200);
    assert.match(await empty.text(), /Paste the CSV or choose its file first/);
    assert.deepEqual(app.failures, []);
  });
});

/*
 * td 06-12 (decision 12) · A file that cannot be a CSV is refused on the form.
 *
 * A PNG or random bytes chosen as the file reached "Which column is which?"
 * as a table of replacement characters; an empty file fell back to whatever
 * was pasted, under a hint saying a chosen file is used instead; and the note
 * that a file was not UTF-8 showed on the mapping screen and after importing,
 * but not on the page that asks whether to import.
 */
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89, 0, 0, 0, 0x0d, 0x49, 0x44, 0x41, 0x54,
]);

/** Bytes with no pattern: a seeded generator, so the test reads the same file every run. */
function noise(length: number): Uint8Array {
  const out = new Uint8Array(length);
  let x = 0x2f6e2b1;
  for (let i = 0; i < length; i++) {
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    out[i] = x & 0xff;
  }
  return out;
}

describe("whyNotCsv", () => {
  const file = (bytes: Uint8Array, filename = "statement.csv") => ({ filename, bytes });
  const why = (bytes: Uint8Array, filename?: string, opts?: { pdfForm?: boolean }) =>
    whyNotCsv(file(bytes, filename), decodeCsvBytes(bytes).text, opts);
  const ascii = (text: string) => new TextEncoder().encode(text);

  test("text in any of the encodings that import is not held back", () => {
    assert.equal(why(ascii(CSV)), null);
    assert.equal(why(new Uint8Array([0xef, 0xbb, 0xbf, ...ascii(CSV)])), null);
    assert.equal(why(utf16(CSV, "le")), null);
    assert.equal(why(utf16(CSV, "be")), null);
    // Windows-1252: "CAFÉ" with É as the single byte 0xC9.
    assert.equal(why(new Uint8Array([...ascii("Date,Narration,Amount\n03-09-2026,CAF"), 0xc9, ...ascii(",-50.00\n")])), null);
    // An 8-bit export that is mostly not ASCII (a narration in a legacy script).
    const legacy = new Uint8Array([...ascii("Date,Narration,Amount\n03-09-2026,"), ...new Uint8Array(40).fill(0xe0), ...ascii(",-50.00\n")]);
    assert.equal(why(legacy), null);
    // Tabs, form feeds, a DOS Ctrl-Z at the end, Malayalam and an emoji.
    assert.equal(why(ascii("Date\tNarration\tAmount\r\n03-09-2026\tചായ ☕\t-20.00\r\n\f\x1a")), null);
  });

  test("a picture, a PDF, a workbook and a zip are each named, with what to do", () => {
    assert.match(why(PNG, "statement.png")!, /^statement\.png is a picture/);
    assert.match(why(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]), "IMG_1.jpg")!, /is a picture/);
    assert.match(why(ascii("%PDF-1.7\n%\xe2\xe3\n1 0 obj"), "sept.pdf")!, /is a PDF.*A statement PDF/);
    assert.doesNotMatch(why(ascii("%PDF-1.7\n"), "sept.pdf", { pdfForm: false })!, /A statement PDF/);
    assert.match(why(new Uint8Array([0x50, 0x4b, 3, 4, 20, 0, 6, 0]), "sept.xlsx")!, /spreadsheet workbook.*save it as CSV/);
    assert.match(why(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), "sept.xls")!, /spreadsheet workbook/);
    assert.match(why(new Uint8Array([0x50, 0x4b, 3, 4, 20, 0, 6, 0]), "sept.zip")!, /zip file.*Unzip/);
  });

  test("bytes that are no kind of text are refused; a file of spaces has nothing to read", () => {
    assert.match(why(noise(4096), "blob.csv")!, /^blob\.csv is not a text file/);
    assert.match(why(ascii("  \r\n\n"), "blank.csv")!, /has no text in it/);
  });

  test("UTF-16 saved without its byte-order mark is read, not refused", () => {
    for (const order of ["le", "be"] as const) {
      const bytes = utf16(CSV, order).subarray(2);
      const out = decodeCsvBytes(bytes);
      assert.equal(out.text, CSV, order);
      assert.equal(out.encoding, order === "le" ? "UTF-16LE" : "UTF-16BE");
      assert.equal(why(bytes), null);
    }
  });
});

describe("the CSV form refuses a file that is not a CSV, and stays where it was", () => {
  let db: DB;
  let app: TestApp;
  let first: string;
  let second: string;

  before(async () => {
    db = freshDb();
    seedMember(db, "m", "Ravi");
    const ravi: Actor = { memberId: "m", source: "ui" };
    first = createAccount(db, ravi, { name: "First savings", kind: "budget", subtype: "savings", openingDate: "2026-08-01" }).id;
    second = createAccount(db, ravi, { name: "Second savings", kind: "budget", subtype: "savings", openingDate: "2026-08-01" }).id;
    app = await startTestApp(db, { memberId: "m" });
  });
  after(async () => {
    await app.close();
  });

  async function send(bytes: Uint8Array, name: string, extra: Record<string, string> = {}) {
    const form = new FormData();
    form.set("account_id", second);
    form.set("csv", "");
    form.set("preview", "1");
    for (const [k, v] of Object.entries(extra)) form.set(k, v);
    form.set("csv_file", new Blob([bytes], { type: "text/csv" }), name);
    return app.get("/import", { method: "POST", body: form, headers: { Origin: app.baseUrl } });
  }
  const nothingKept = () => {
    assert.equal(queryAll(db, `SELECT id FROM import_batches`).length, 0);
    assert.equal(queryAll(db, `SELECT id FROM staged_transactions`).length, 0);
    assert.equal(queryAll(db, `SELECT id FROM import_previews`).length, 0);
  };

  test("a PNG stays on the import form with a sentence, the account and the file name kept", async () => {
    const res = await send(PNG, "statement.png", { file_name: "sept-statement" });
    assert.equal(res.status, 200);
    const page = await res.text();
    assert.doesNotMatch(page, /Which column is which/);
    assert.match(page, /<h1>Import a statement<\/h1>/);
    assert.match(page, /role="alert"[^>]*>statement\.png is a picture/);
    // Under the heading, above the PDF card: on a phone it was below the first screen.
    assert.ok(page.indexOf('id="import-error"') < page.indexOf("A statement PDF"), "the refusal is not at the top");
    assert.match(page, new RegExp(`<option value="${second}" selected>`));
    assert.doesNotMatch(page, new RegExp(`<option value="${first}" selected>`));
    assert.match(page, /name="file_name"[^>]*value="sept-statement"/);
    nothingKept();
  });

  test("random bytes are refused the same way", async () => {
    const page = await (await send(noise(2048), "download.csv")).text();
    assert.doesNotMatch(page, /Which column is which/);
    assert.match(page, /download\.csv is not a text file/);
    nothingKept();
  });

  test("an empty file is refused even when text was pasted, and the pasted text stays", async () => {
    const pasted = "Date,Narration,Amount\n04-09-2026,KIRANA,-75.00";
    const res = await send(new Uint8Array(0), "never-finished.csv", { csv: pasted });
    assert.equal(res.status, 200);
    const page = await res.text();
    assert.match(page, /never-finished\.csv is empty \(0 bytes\)/);
    assert.match(page, /<textarea id="csv"[^>]*>Date,Narration,Amount\r?\n04-09-2026,KIRANA,-75\.00<\/textarea>/);
    assert.match(page, new RegExp(`<option value="${second}" selected>`));
    nothingKept();
  });

  test("a file that was not UTF-8 says so on the page that asks whether to import", async () => {
    const bytes = new Uint8Array([
      ...new TextEncoder().encode("Date,Narration,Amount\n03-09-2026,CAF"), 0xc9,
      ...new TextEncoder().encode(" COFFEE DAY,-50.00\n"),
    ]);
    const res = await send(bytes, "old-export.csv");
    assert.equal(res.status, 303);
    const location = res.headers.get("location") ?? "";
    assert.match(location, /^\/import\/preview\//);
    const page = await (await app.get(location)).text();
    assert.match(page, /Check before importing/);
    assert.match(page, /data-encoding-note>Some of the file was not UTF-8/);
    await app.post(`${location}/discard`, {});
  });

  test("the same note follows a file through the column-mapping step", async () => {
    const bytes = new Uint8Array([
      ...new TextEncoder().encode("When;What;How much\n03-09-2026;CAF"), 0xc9,
      ...new TextEncoder().encode(" COFFEE DAY;-50.00\n05-09-2026;TEA;-10.00\n"),
    ]);
    const mapping = await send(bytes, "odd-columns.csv");
    const page = await mapping.text();
    assert.match(page, /Which column is which/);
    assert.match(page, /not UTF-8/);
    const csv = /<textarea name="csv" hidden>([^<]*)<\/textarea>/.exec(page)![1]!;
    const res = await app.post("/import/map", {
      account_id: second, csv, profile_name: "Odd", preview: "1", delimiter: "semicolon",
      header_row: "0", date: "0", narration: "1", amount: "2", date_format: "dd-mm-yyyy",
    });
    assert.equal(res.status, 303);
    const location = res.headers.get("location") ?? "";
    const check = await (await app.get(location)).text();
    assert.match(check, /data-encoding-note>Some of the file was not UTF-8/);
    assert.deepEqual(app.failures, []);
  });
});
