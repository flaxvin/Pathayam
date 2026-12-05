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

describe("every page carries its own link preview", () => {
  const pages = readdirSync("website").filter((f) => f.endsWith(".html"));
  const SITE = "https://pathayam.app";
  function meta(html: string, attr: "property" | "name", key: string): string | undefined {
    return html.match(new RegExp(`<meta ${attr}="${key}" content="([^"]*)">`))?.[1];
  }

  test("a title naming the page and Pathayam", () => {
    for (const name of pages) {
      const title = page(name).match(/<title>([^<]+)<\/title>/)?.[1] ?? "";
      assert.match(title, /Pathayam/, `${name}: "${title}"`);
      assert.match(title, / · /, `${name}: "${title}" names only one thing`);
    }
  });

  test("one canonical link, at the address the sitemap gives it", () => {
    const sitemap = readFileSync("website/sitemap.xml", "utf8");
    for (const name of pages) {
      const html = page(name);
      const canon = [...html.matchAll(/<link rel="canonical" href="([^"]+)">/g)].map((m) => m[1]);
      const url = name === "index.html" ? `${SITE}/` : `${SITE}/${name}`;
      assert.deepEqual(canon, [url], name);
      assert.ok(sitemap.includes(`<loc>${url}</loc>`), `${name}: canonical not in the sitemap`);
    }
  });

  test("Open Graph and Twitter tags that agree with the page", () => {
    for (const name of pages) {
      const html = page(name);
      const title = html.match(/<title>([^<]+)<\/title>/)![1];
      const desc = meta(html, "name", "description");
      const url = name === "index.html" ? `${SITE}/` : `${SITE}/${name}`;
      assert.equal(meta(html, "property", "og:title"), title, name);
      assert.equal(meta(html, "property", "og:description"), desc, name);
      assert.equal(meta(html, "property", "og:url"), url, name);
      assert.equal(meta(html, "property", "og:image"), `${SITE}/img/og.png`, name);
      assert.ok(meta(html, "property", "og:image:alt"), `${name}: og:image without alt text`);
      assert.equal(meta(html, "name", "twitter:card"), "summary_large_image", name);
      assert.equal(meta(html, "name", "twitter:title"), title, name);
      assert.equal(meta(html, "name", "twitter:image"), `${SITE}/img/og.png`, name);
    }
  });

  test("and the image is a 1200 by 630 PNG that ships with the site", () => {
    const png = readFileSync("website/img/og.png");
    assert.equal(png.subarray(1, 4).toString("latin1"), "PNG");
    assert.equal(png.readUInt32BE(16), 1200);
    assert.equal(png.readUInt32BE(20), 630);
  });
});

describe("TD3-1 · what the pricing page says runs on an on-demand plan is true", () => {
  const faq = flat(page("pricing.html").split('id="faq-ondemand"')[1]!.split("</details>")[0]!);

  test("it does not promise scheduled work runs whether or not anyone is using the app", () => {
    // Every job is a timer inside the process; a stopped machine runs none.
    assert.doesNotMatch(faq, /runs on both, whether or not anyone/);
    assert.doesNotMatch(faq, /the digest/, "the digest is worked out when a page opens, not scheduled");
  });

  test("it says work runs while awake, and that on demand is woken at least hourly", () => {
    assert.match(faq, /runs whenever the container is awake/);
    assert.match(faq, /wake it at least once an hour/);
  });

  test("and something does wake it: an hourly workflow asks each listed instance for /healthz", () => {
    const wake = readFileSync(".github/workflows/wake.yml", "utf8");
    assert.match(wake, /cron: '\d+ \* \* \* \*'/, "not hourly");
    assert.match(wake, /\/healthz/);
    assert.match(wake, /\$\{\{ secrets\.WAKE_URLS \}\}/);
    assert.doesNotMatch(wake, /vars\.WAKE_URLS/, "instance addresses are a secret, never a repository variable");
    assert.doesNotMatch(wake, /echo[^\n]*\$(url|base)\b/, "the run log must not print an instance's address");
  });
});

describe("TD3-2 · the public privacy policy discloses the hosted security log", () => {
  const html = flat(page("privacy.html"));
  const row = html.split('<td data-label="Category">Security log</td>')[1]?.split("</tr>")[0] ?? "";

  test("there is a Security log row in What we hold", () => {
    assert.ok(row, "no Security log row");
  });

  test("it names the IP address, the events and a year's retention, as security-log.ts keeps them", () => {
    assert.match(row, /IP address/);
    for (const event of [/sign-in/, /consents/, /export/, /erasure/, /AI connections/]) assert.match(row, event);
    assert.match(row, /one year/);
    assert.match(row, /not which pages anyone reads/);
  });
});

describe("TD3-9 · the website terms match what the tax estimate models", () => {
  test("surcharge relief is disclaimed only where capital gains alone cross the line", () => {
    const html = flat(page("terms.html"));
    assert.doesNotMatch(html, /does not model marginal relief on surcharge, losses/);
    assert.match(html, /marginal relief on surcharge where capital gains alone take income over a surcharge threshold/);
  });
});
