// Feature share links: each feature page has its own canonical URL, social card and 1200x630 image.
// Run: node --test site/share-links.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const HERE = dirname(fileURLToPath(import.meta.url));
const SITE = "https://ctrlall.app";
// byo-relay is the self-host page: it keeps its URL and takes its own card instead of a /self-host duplicate.
const SLUGS = ["remote-control", "multiplayer", "automatic-routing", "bots", "byo-relay"];
const read = (f) => readFileSync(join(HERE, f), "utf8");
const meta = (html, key) => html.match(new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)"`))?.[1];

test("each feature page carries its canonical, og and twitter card", () => {
  const seenImages = new Set();
  for (const slug of SLUGS) {
    const html = read(`${slug}.html`);
    const url = `${SITE}/${slug}`;
    assert.equal([...html.matchAll(/<link rel="canonical" href="([^"]+)"/g)].map((m) => m[1]).join(), url, slug);
    assert.equal(meta(html, "og:url"), url, slug);
    const image = meta(html, "og:image");
    assert.match(image, new RegExp(`^${SITE}/assets/share/${slug}-v\\d+\\.png$`), `${slug} image is absolute, versioned and its own`);
    assert.equal(meta(html, "twitter:image"), image, slug);
    assert.ok(!seenImages.has(image), `${slug} reuses an image`);
    seenImages.add(image);
    assert.equal(meta(html, "twitter:card"), "summary_large_image", slug);
    assert.equal(meta(html, "og:image:width"), "1200");
    assert.equal(meta(html, "og:image:height"), "630");
    for (const key of ["og:title", "og:description", "og:image:alt", "twitter:title", "twitter:description", "twitter:image:alt", "description"]) {
      assert.ok(meta(html, key), `${slug} ${key}`);
    }
    assert.equal(meta(html, "twitter:title"), meta(html, "og:title"), slug);
    assert.equal(meta(html, "twitter:image:alt"), meta(html, "og:image:alt"), slug);
    assert.match(html, /<title>[^<]+<\/title>/);
    assert.equal(html.split("<h1").length - 1, 1, `${slug} has one h1`);
  }
});

test("each share image is a real 1200x630 PNG of its own", () => {
  const hashes = new Map();
  for (const slug of SLUGS) {
    const path = /assets\/share\/[a-z-]+-v\d+\.png/.exec(read(`${slug}.html`))[0];
    assert.ok(existsSync(join(HERE, path)), path);
    const buf = readFileSync(join(HERE, path));
    assert.deepEqual([...buf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], path);
    assert.equal(buf.readUInt32BE(16), 1200, path);
    assert.equal(buf.readUInt32BE(20), 630, path);
    assert.ok(buf.length > 20_000 && buf.length < 1_000_000, `${path} ${buf.length} bytes`);
    const hash = createHash("sha256").update(buf).digest("hex");
    assert.ok(!hashes.has(hash), `${path} duplicates ${hashes.get(hash)}`);
    hashes.set(hash, path);
  }
});

test("/features links every feature page, and the generated files list them", () => {
  const features = read("features.html");
  for (const slug of SLUGS) assert.ok(features.includes(`href="/${slug}"`), `features links /${slug}`);
  const sitemap = read("sitemap.xml");
  const llms = read("llms.txt");
  for (const slug of SLUGS) {
    assert.ok(sitemap.includes(`<loc>${SITE}/${slug}</loc>`), `sitemap ${slug}`);
    assert.ok(llms.includes(`${SITE}/${slug}`), `llms.txt ${slug}`);
  }
  assert.ok(!sitemap.includes("/self-host"), "no duplicate /self-host page");
  assert.ok(read("_headers").includes("/assets/share/*"), "versioned share images are cached");
});

test("feature copy stays inside what ships", () => {
  const strip = (s) => s.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  const bots = strip(read("bots.html"));
  assert.match(bots, /Available in 1\.0\.39/);
  assert.match(bots, /does not hand work to bots on its own/);
  for (const bad of [/Preview · not released/, /not released/i, /is a preview/i, /\bPR ?#?466\b/, /Grok Bot/, /Claude Duet/, /Instinct|Muse|Dots|Telegram/i, /works with (any|every|all) bots?/i, /delegat(es|ion) (is )?(available|live)/i]) {
    assert.doesNotMatch(bots, bad);
  }
  const auto = strip(read("automatic-routing.html"));
  assert.match(auto, /Automatic · Preview/);
  assert.match(auto, /Claude Code and Codex/);
  assert.match(auto, /manual only/);
  assert.match(auto, /Agent rooms, guests, bots and automations keep manual engine selection/);
  for (const bad of [/any (engine|model|harness)/i, /every (engine|model|harness)/i, /all (engines|models|harnesses)/i, /generally available/i]) {
    assert.doesNotMatch(auto, bad);
  }
  for (const slug of SLUGS) assert.doesNotMatch(strip(read(`${slug}.html`)), /10x|retention|no overage|\u2014/i, slug);
});
