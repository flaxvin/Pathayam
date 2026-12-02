/**
 * What the public site, pathayam.app, promises in its own markup.
 *
 * These pages are static files with no build step, so nothing else notices
 * when a price, a label and the terms drift apart, or when a page goes out
 * without the tags a link preview needs. Each check here is a claim a visitor
 * reads, held to the figures beside it.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

function page(name: string): string {
  return readFileSync(`website/${name}`, "utf8");
}
function flat(value: string): string {
  return value.replace(/\s+/g, " ");
}

describe("pricing: the annual saving the page claims is true", () => {
  const pricing = page("pricing.html");
  const blocks = [...pricing.matchAll(
    /data-od-m="(\d+)" data-od-y="(\d+)"\s+data-ao-m="(\d+)" data-ao-y="(\d+)"/g,
  )].map((m) => m.slice(1).map(Number));

  test("every hosted tier has its four prices", () => {
    assert.equal(blocks.length, 3);
  });

  test("the label says 4+ months free", () => {
    assert.match(pricing, /Annual <span class="seg__save">4\+ months free<\/span>/);
  });

  test("so every annual price is at most eight monthly ones", () => {
    for (const [odM, odY, aoM, aoY] of blocks) {
      assert.ok(odY! <= odM! * 8, `on demand: ₹${odY}/year is less than 4 months free on ₹${odM}/month`);
      assert.ok(aoY! <= aoM! * 8, `always on: ₹${aoY}/year is less than 4 months free on ₹${aoM}/month`);
    }
  });

  test("and the terms describe annual billing the same way", () => {
    const terms = flat(page("terms.html"));
    assert.doesNotMatch(terms, /ten months' price/);
    assert.match(terms, /Annual costs at most eight months at the monthly price/);
  });
});

describe("the home page describes hosting as a product, not a favour", () => {
  test("a household gets a dedicated instance; nobody says they will set one up", () => {
    const index = flat(page("index.html"));
    assert.doesNotMatch(index, /set up a dedicated instance/);
    assert.match(index, /Your household gets a dedicated instance, with its own server and database\./);
  });
});

describe("the terms say how to cancel in a way that works", () => {
  test("by writing to us, since the app has no billing screen", () => {
    const terms = flat(page("terms.html"));
    assert.doesNotMatch(terms, /from within the app/);
    assert.match(terms, /Cancel at any time by writing to us at .*support@pathayam\.app/);
  });
});

describe("the home page's masking claim covers only what is masked", () => {
  test("masking is the AI connection's answers; the key's API reads are not masked, and it says so", () => {
    const index = flat(page("index.html"));
    assert.doesNotMatch(index, /masked in what the AI connection sends/);
    assert.match(index, /masked in what the AI connection answers/);
    assert.match(index, /The same key can also read the app&rsquo;s API pages, such as the full export, unmasked/);
  });
});

describe("every page loads its stylesheets without a second round trip", () => {
  const pages = readdirSync("website").filter((f) => f.endsWith(".html"));

  test("no stylesheet on the site uses @import", () => {
    for (const css of readdirSync("website").filter((f) => f.endsWith(".css"))) {
      assert.doesNotMatch(page(css), /@import/, `${css} imports another stylesheet`);
    }
  });

  test("each page links tokens.css, then base.css, then style.css", () => {
    for (const name of pages) {
      const links = [...page(name).matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map((m) => m[1]!);
      const order = ["tokens.css", "base.css", "style.css"].map((f) => links.indexOf(f));
      assert.ok(order.every((i) => i >= 0), `${name} misses one of tokens.css, base.css, style.css`);
      assert.deepEqual([...order].sort((a, b) => a - b), order, `${name} links them out of order`);
    }
  });
});
