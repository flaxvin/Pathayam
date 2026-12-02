/**
 * Encryption cases the qpdf fixtures do not cover on their own, built by
 * re-keying those fixtures here. The helpers below follow ISO 32000-2 without
 * reusing decrypt.ts, and each is first checked against qpdf's own output, so
 * a mistake shared by the decryptor and its test cannot pass unnoticed.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createHash, createCipheriv, createDecipheriv } from "node:crypto";
import { readDocument, expandObjectStreams } from "./objects.ts";
import { decryptDocument, WrongPassword } from "./decrypt.ts";
import { extractText } from "./text.ts";
import { rc4 } from "./rc4.ts";
import { FIXTURES, CAS_PASSWORD } from "./fixtures.test-data.ts";

const latin1 = (b: Uint8Array): string => Buffer.from(b).toString("latin1");
const fromLatin1 = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, "latin1"));
const hex = (b: Uint8Array): string => Buffer.from(b).toString("hex");
const unhex = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, "hex"));
const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

function read(bytes: Uint8Array, password: string): string {
  const doc = readDocument(bytes);
  decryptDocument(doc, password);
  expandObjectStreams(doc);
  return extractText(doc);
}

/** The hex string value of `/Key <...>` in the file's encryption dictionary. */
function encryptEntry(file: string, key: string): Uint8Array {
  const m = new RegExp(`/${key} <([0-9a-f]+)>`).exec(file);
  assert.ok(m, `no /${key}`);
  return unhex(m[1]!);
}

// ---------------------------------------------------------------------------
// Revision 6 (AES-256)
// ---------------------------------------------------------------------------

/** Algorithm 2.B, written from the standard. */
function hash2B(password: Uint8Array, salt: Uint8Array, udata: Uint8Array): Uint8Array {
  let k = new Uint8Array(createHash("sha256").update(password).update(salt).update(udata).digest());
  for (let round = 0; ; round++) {
    const k1 = Buffer.concat(Array.from({ length: 64 }, () => Buffer.concat([password, k, udata])));
    const c = createCipheriv("aes-128-cbc", k.subarray(0, 16), k.subarray(16, 32));
    c.setAutoPadding(false);
    const e = Buffer.concat([c.update(k1), c.final()]);
    let sum = 0;
    for (let i = 0; i < 16; i++) sum += e[i]!;
    k = new Uint8Array(createHash(["sha256", "sha384", "sha512"][sum % 3]!).update(e).digest());
    if (round >= 63 && e[e.length - 1]! <= round + 1 - 32) break;
  }
  return k.subarray(0, 32);
}

function aes256NoIv(key: Uint8Array, data: Uint8Array, encrypt: boolean): Uint8Array {
  const c = (encrypt ? createCipheriv : createDecipheriv)("aes-256-cbc", key, new Uint8Array(16));
  c.setAutoPadding(false);
  return new Uint8Array(Buffer.concat([c.update(data), c.final()]));
}

/**
 * The qpdf AES-256 fixture with new passwords: the same file key (so every
 * string and stream stays as qpdf encrypted it), wrapped again for a user
 * password nobody is told and the owner password the bank tells the customer.
 * Algorithms 8 and 9, with fixed salts.
 */
function rekeyAes256(userPassword: string, ownerPassword: string): Uint8Array {
  const file = latin1(FIXTURES.aes_256);
  const u = encryptEntry(file, "U");
  const fileKey = aes256NoIv(
    hash2B(utf8(CAS_PASSWORD), u.subarray(40, 48), new Uint8Array(0)),
    encryptEntry(file, "UE"),
    false,
  );

  const uSalts = utf8("uvsaltukeysalt!!").subarray(0, 16);
  const newU = Buffer.concat([hash2B(utf8(userPassword), uSalts.subarray(0, 8), new Uint8Array(0)), uSalts]);
  const newUE = aes256NoIv(hash2B(utf8(userPassword), uSalts.subarray(8, 16), new Uint8Array(0)), fileKey, true);
  const oSalts = utf8("ovsaltokeysalt!!").subarray(0, 16);
  const newO = Buffer.concat([hash2B(utf8(ownerPassword), oSalts.subarray(0, 8), newU), oSalts]);
  const newOE = aes256NoIv(hash2B(utf8(ownerPassword), oSalts.subarray(8, 16), newU), fileKey, true);

  const out = file
    .replace(/\/U <[0-9a-f]+>/, `/U <${hex(newU)}>`)
    .replace(/\/UE <[0-9a-f]+>/, `/UE <${hex(newUE)}>`)
    .replace(/\/O <[0-9a-f]+>/, `/O <${hex(newO)}>`)
    .replace(/\/OE <[0-9a-f]+>/, `/OE <${hex(newOE)}>`);
  return fromLatin1(out);
}

describe("PDF decryption · import P1 an AES-256 statement opened with its owner password", () => {
  test("the test's own Algorithm 2.B agrees with qpdf, for both passwords", () => {
    const file = latin1(FIXTURES.aes_256);
    const u = encryptEntry(file, "U");
    const o = encryptEntry(file, "O");
    const pw = utf8(CAS_PASSWORD);
    assert.equal(hex(hash2B(pw, u.subarray(32, 40), new Uint8Array(0))), hex(u.subarray(0, 32)));
    assert.equal(hex(hash2B(pw, o.subarray(32, 40), u.subarray(0, 48))), hex(o.subarray(0, 32)));
  });

  const bank = rekeyAes256("CUST-00042-internal", "RAVI0101");

  test("the owner password the bank gives out opens it", () => {
    const text = read(bank, "RAVI0101");
    assert.match(text, /Consolidated Account Statement/);
    assert.match(text, /INF179K01XQ0/);
  });

  test("the user password still opens it, and anything else is refused", () => {
    assert.match(read(bank, "CUST-00042-internal"), /Consolidated Account Statement/);
    assert.throws(() => read(bank, "RAVI0102"), WrongPassword);
    assert.throws(() => read(bank, ""), WrongPassword);
  });
});

// ---------------------------------------------------------------------------
// Revisions 2 to 4 (RC4): generation numbers
// ---------------------------------------------------------------------------

const PAD = unhex("28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a");

/** Algorithm 2 for a 128-bit RC4 file, written from the standard. */
function rc4FileKey(file: string, password: string): Uint8Array {
  const pw = utf8(password).subarray(0, 32);
  const padded = Buffer.concat([pw, PAD.subarray(0, 32 - pw.length)]);
  const p = Number(/\/P (-?\d+)/.exec(file)![1]);
  const pBytes = Buffer.alloc(4);
  pBytes.writeInt32LE(p);
  const id = unhex(/\/ID \[ ?<([0-9a-f]+)>/.exec(file)![1]!);
  let key = new Uint8Array(createHash("md5")
    .update(padded).update(encryptEntry(file, "O").subarray(0, 32)).update(pBytes).update(id).digest());
  for (let i = 0; i < 50; i++) key = new Uint8Array(createHash("md5").update(key).digest());
  return key.subarray(0, 16);
}

/** Algorithm 1: the key for one object. */
function rc4ObjectKey(fileKey: Uint8Array, num: number, gen: number): Uint8Array {
  const salt = Buffer.from([num & 0xff, (num >> 8) & 0xff, (num >> 16) & 0xff, gen & 0xff, (gen >> 8) & 0xff]);
  return new Uint8Array(createHash("md5").update(fileKey).update(salt).digest()).subarray(0, 16);
}

/**
 * The qpdf RC4 fixture with the page's content stream moved to generation 1,
 * as an incremental update that reuses an object number leaves it: written as
 * "N 1 obj", referred to as "N 1 R", encrypted with the generation-1 key.
 */
function contentsAtGeneration1(): { bytes: Uint8Array; num: number } {
  let file = latin1(FIXTURES.rc4_128);
  const num = Number(/\/Contents (\d+) 0 R/.exec(file)![1]);
  const fileKey = rc4FileKey(file, CAS_PASSWORD);

  const header = `${num} 0 obj`;
  const at = file.indexOf(header);
  const start = file.indexOf("stream", at) + "stream".length + (file[file.indexOf("stream", at) + 6] === "\r" ? 2 : 1);
  const end = file.indexOf("endstream", start);
  let rawEnd = end;
  while (file[rawEnd - 1] === "\n" || file[rawEnd - 1] === "\r") rawEnd--;
  const raw = fromLatin1(file.slice(start, rawEnd));
  const plain = rc4(rc4ObjectKey(fileKey, num, 0), raw);
  assert.equal(plain[0], 0x78, "the content stream should be Flate data once decrypted");
  const again = rc4(rc4ObjectKey(fileKey, num, 1), plain);

  file = file.slice(0, at) + `${num} 1 obj` + file.slice(at + header.length, start) +
    latin1(again) + file.slice(rawEnd);
  file = file.replace(`/Contents ${num} 0 R`, `/Contents ${num} 1 R`);
  return { bytes: fromLatin1(file), num };
}

describe("PDF decryption · import P2 an object with a generation other than 0", () => {
  test("the test's own Algorithm 2 agrees with qpdf", () => {
    // Algorithm 6 for R3/R4: the first 16 bytes of /U.
    const file = latin1(FIXTURES.rc4_128);
    assert.match(file, /\/R [34]/);
    const id = unhex(/\/ID \[ ?<([0-9a-f]+)>/.exec(file)![1]!);
    const key = rc4FileKey(file, CAS_PASSWORD);
    let check = rc4(key, new Uint8Array(createHash("md5").update(PAD).update(id).digest()));
    for (let i = 1; i <= 19; i++) check = rc4(key.map((b) => b ^ i), check);
    assert.equal(hex(check), hex(encryptEntry(file, "U").subarray(0, 16)));
  });

  test("is decrypted with its own generation's key, so the page still reads", () => {
    const { bytes, num } = contentsAtGeneration1();
    assert.match(latin1(bytes), new RegExp(`\\b${num} 1 obj`));
    const text = read(bytes, CAS_PASSWORD);
    assert.match(text, /Consolidated Account Statement/);
    assert.match(text, /HDFC Liquid Fund - Direct Plan - Growth Option/);
  });
});
