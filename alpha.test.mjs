// node --test site/alpha.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import worker from "./worker.js";
import { normaliseLinkedIn, normaliseWhatsApp } from "./alpha.js";

const TOKEN = "t".repeat(40);
const realFetch = globalThis.fetch;
const ctx = () => { const jobs = []; return { waitUntil: (p) => jobs.push(p), jobs }; };

function env(extra = {}) {
  const store = new Map(), meta = new Map(), points = [];
  const KV = {
    put: async (k, v, o = {}) => { store.set(k, v); if (o.metadata) meta.set(k, o.metadata); },
    get: async (k) => store.get(k) ?? null,
    delete: async (k) => { store.delete(k); meta.delete(k); },
    list: async ({ prefix = "" } = {}) => ({ keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name, metadata: meta.get(name) })), list_complete: true }),
  };
  return { KV, EVENTS: { writeDataPoint: (p) => points.push(p) }, LEAD_URL: "https://lead.test/signup", store, points, ...extra };
}
function fakeNet() {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => { calls.push({ url: String(url), init }); return new Response("{}", { status: 200 }); };
  return calls;
}
test.afterEach(() => { globalThis.fetch = realFetch; });

const good = (over = {}) => ({
  name: "Asha Rao", email: "Asha@Example.com", wa: "+91 98765 43210", linkedin: "linkedin.com/in/asha-rao", use: "Agent runs from my phone",
  wa_consent: true, news: false, website: "", utm: { utm_source: "linkedin", utm_medium: "social", utm_campaign: "alpha" }, referrer: "https://www.linkedin.com/feed/", ...over,
});
const signup = (e, body, { origin = "https://ctrlall.app", ip = "9.9.9.9" } = {}) =>
  worker.fetch(new Request("https://ctrlall.app/api/alpha", {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip, ...(origin ? { Origin: origin } : {}) },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }), e, ctx());
const admin = (e, path, { token = TOKEN, method = "GET", body } = {}) =>
  worker.fetch(new Request(`https://ctrlall.app${path}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }), e, ctx());

test("a valid signup is stored with its campaign tags, and the event carries no personal data", async () => {
  const e = env();
  const res = await signup(e, good());
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  const rec = JSON.parse(e.store.get("alpha:asha@example.com"));
  assert.equal(rec.name, "Asha Rao");
  assert.equal(rec.email, "asha@example.com");
  assert.equal(rec.wa, "+919876543210");
  assert.equal(rec.linkedin, "https://linkedin.com/in/asha-rao");
  assert.equal(rec.use, "Agent runs from my phone");
  assert.equal(rec.news, false);
  assert.deepEqual(rec.utm, { utm_source: "linkedin", utm_medium: "social", utm_campaign: "alpha" });
  assert.equal(rec.referrer_host, "www.linkedin.com");
  assert.equal(rec.status, "pending");
  assert.match(rec.at, /^\d{4}-\d\d-\d\dT/);
  assert.equal(e.points.length, 1);
  assert.deepEqual(e.points[0].blobs.slice(0, 5), ["site_alpha_signup", "worker", "worker", "", "linkedin"]);
  const dump = JSON.stringify(e.points);
  for (const pii of ["Asha", "example.com", "98765", "asha-rao", "9.9.9.9"]) assert.ok(!dump.includes(pii), pii);
  // The raw IP is never a KV key or value.
  assert.ok(![...e.store].some(([k, v]) => k.includes("9.9.9.9") || String(v).includes("9.9.9.9")));
});

test("source is direct without a tag and other for an unknown tag", async () => {
  const e = env();
  await signup(e, good({ utm: {} }));
  await signup(e, good({ email: "b@example.com", utm: { utm_source: "newsletter" } }));
  assert.deepEqual(e.points.map((p) => p.blobs[4]), ["direct", "other"]);
});

test("each invalid field is rejected and nothing is stored", async () => {
  const e = env();
  const cases = [
    ["name", { name: "A" }], ["name", { name: "x".repeat(101) }], ["name", { name: 5 }],
    ["email", { email: "nope" }], ["email", { email: "a@b" }], ["email", { email: "a b@example.com" }],
    ["wa", { wa: "9876543210" }], ["wa", { wa: "+0123456789" }], ["wa", { wa: "+12345" }], ["wa", { wa: "+1234567890123456" }], ["wa", { wa: "+91abc" }],
    ["linkedin", { linkedin: "https://example.com/in/asha" }], ["linkedin", { linkedin: "https://linkedin.com.evil.com/in/asha" }],
    ["linkedin", { linkedin: "https://linkedin.com/company/acme" }], ["linkedin", { linkedin: "http://linkedin.com/in/asha" }],
    ["linkedin", { linkedin: "https://evil.com/?x=linkedin.com/in/asha" }], ["linkedin", { linkedin: "" }],
    ["use", { use: "x".repeat(201) }], ["use", { use: 7 }],
    ["wa_consent", { wa_consent: false }], ["wa_consent", { wa_consent: "yes" }], ["wa_consent", { wa_consent: undefined }],
    ["news", { news: "yes" }],
    ["utm", { utm: { utm_source: "x".repeat(101) } }], ["utm", { utm: { utm_source: "a b" } }], ["utm", { utm: { utm_source: "a<b" } }],
    ["utm", { utm: { utm_other: "a" } }], ["utm", { utm: "x" }],
  ];
  for (const [field, over] of cases) {
    const res = await signup(e, good(over), { ip: `10.0.0.${Math.floor(Math.random() * 200)}` });
    assert.equal(res.status, 400, JSON.stringify(over));
    assert.deepEqual(await res.json(), { ok: false, error: "invalid", field }, JSON.stringify(over));
  }
  assert.equal([...e.store.keys()].filter((k) => k.startsWith("alpha:")).length, 0);
  assert.equal(e.points.length, 0);
});

test("the validators accept normal inputs", () => {
  assert.equal(normaliseWhatsApp("+1 (415) 555-2671"), "+14155552671");
  assert.equal(normaliseLinkedIn("https://in.linkedin.com/in/asha-rao/?utm=1"), "https://in.linkedin.com/in/asha-rao");
  assert.equal(normaliseLinkedIn("https://www.linkedin.com/in/asha-rao/"), "https://www.linkedin.com/in/asha-rao");
});

test("bad JSON, an oversize body and a foreign origin are refused", async () => {
  const e = env();
  assert.equal((await signup(e, "{nope")).status, 400);
  assert.equal((await signup(e, "[]")).status, 400);
  assert.equal((await signup(e, JSON.stringify(good({ use: "x".repeat(70000) })))).status, 413);
  for (const origin of ["https://evil.example", null]) {
    const res = await signup(e, good(), { origin });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error, "origin");
  }
  assert.equal((await worker.fetch(new Request("https://ctrlall.app/api/alpha"), e, ctx())).status, 405);
  assert.equal(e.store.size, 0);
});

test("the honeypot gets a silent 200 and stores nothing", async () => {
  const e = env();
  const res = await signup(e, good({ website: "http://spam.test" }));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal(e.store.size, 0);
  assert.equal(e.points.length, 0);
});

test("rate limit: six signups in an hour from one address, the sixth is refused", async () => {
  const e = env();
  for (let i = 0; i < 5; i++) assert.equal((await signup(e, good({ email: `p${i}@example.com` }))).status, 200);
  const res = await signup(e, good({ email: "p6@example.com" }));
  assert.equal(res.status, 429);
  assert.equal((await signup(e, good({ email: "other@example.com" }), { ip: "8.8.8.8" })).status, 200);
  assert.ok(!e.store.has("alpha:p6@example.com"));
});

test("a repeat signup updates the record and keeps its status", async () => {
  const e = env({ ALPHA_ADMIN_TOKEN: TOKEN });
  await signup(e, good());
  await admin(e, "/api/alpha/admin/decide", { method: "POST", body: { email: "asha@example.com", decision: "approved" } });
  await signup(e, good({ use: "Changed" }));
  const rec = JSON.parse(e.store.get("alpha:asha@example.com"));
  assert.equal(rec.use, "Changed");
  assert.equal(rec.status, "approved");
  assert.ok(rec.decided_at);
});

test("news consent sends the email to the lead endpoint with the alpha slug; no consent sends nothing", async () => {
  const calls = fakeNet();
  const e = env();
  const c = ctx();
  await worker.fetch(new Request("https://ctrlall.app/api/alpha", { method: "POST", headers: { Origin: "https://ctrlall.app" }, body: JSON.stringify(good({ news: true })) }), e, c);
  await Promise.all(c.jobs);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://lead.test/signup");
  assert.deepEqual(JSON.parse(calls[0].init.body), { email: "asha@example.com", articleSlug: "ctrlall-alpha", vertical: "ctrlall" });
  await signup(e, good({ email: "no@example.com", news: false }));
  assert.equal(calls.length, 1);
});

test("admin: 404 when the secret is unset, 401 without or with a wrong token", async () => {
  const unset = env();
  for (const [p, m] of [["/api/alpha/admin/list", "GET"], ["/api/alpha/admin/decide", "POST"], ["/alpha/admin", "GET"]]) {
    const res = await admin(unset, p, { method: m, token: TOKEN, body: m === "POST" ? { email: "a@b.co", decision: "approved" } : undefined });
    assert.equal(res.status, 404, p);
  }
  const e = env({ ALPHA_ADMIN_TOKEN: TOKEN });
  for (const token of [null, "wrong", TOKEN + "x", TOKEN.slice(1), ""]) {
    for (const [p, m] of [["/api/alpha/admin/list", "GET"], ["/api/alpha/admin/decide", "POST"]]) {
      const res = await admin(e, p, { method: m, token, body: m === "POST" ? { email: "a@b.co", decision: "approved" } : undefined });
      assert.equal(res.status, 401, `${p} ${token}`);
      assert.equal(res.headers.get("X-Robots-Tag"), "noindex, nofollow");
      assert.equal(res.headers.get("Cache-Control"), "no-store");
    }
  }
});

test("admin page: noindex, no-store, CSP with a nonce, no data inside", async () => {
  const e = env({ ALPHA_ADMIN_TOKEN: TOKEN });
  await signup(e, good());
  const res = await admin(e, "/alpha/admin", { token: null });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  const html = await res.text();
  const csp = res.headers.get("Content-Security-Policy");
  const nonce = /nonce-([A-Za-z0-9+/=]+)/.exec(csp)[1];
  assert.ok(html.includes(`nonce="${nonce}"`));
  assert.ok(!html.includes("__NONCE__") && !html.includes("Asha") && !html.includes(TOKEN));
  assert.match(html, /sessionStorage/);
  assert.match(html, /Open WhatsApp/);
  assert.match(html, /Export CSV/);
});

test("admin list: filters by status, newest first, and decide moves records", async () => {
  const e = env({ ALPHA_ADMIN_TOKEN: TOKEN });
  for (const [n, who] of [[1, "a"], [2, "b"], [3, "c"]]) {
    await signup(e, good({ email: `${who}@example.com`, name: `Person ${who}` }), { ip: `1.1.1.${n}` });
    const key = `alpha:${who}@example.com`, rec = JSON.parse(e.store.get(key));
    rec.at = `2026-12-0${n}T10:00:00.000Z`;
    await e.KV.put(key, JSON.stringify(rec), { metadata: { at: rec.at, status: rec.status } });
  }
  let res = await admin(e, "/api/alpha/admin/list");
  let j = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual(j.items.map((r) => r.email), ["c@example.com", "b@example.com", "a@example.com"]);
  assert.equal((await admin(e, "/api/alpha/admin/list?status=bogus")).status, 400);

  res = await admin(e, "/api/alpha/admin/decide", { method: "POST", body: { email: "B@example.com", decision: "rejected" } });
  assert.deepEqual(await res.json(), { ok: true, status: "rejected" });
  assert.equal((await (await admin(e, "/api/alpha/admin/list?status=pending")).json()).count, 2);
  j = await (await admin(e, "/api/alpha/admin/list?status=rejected")).json();
  assert.deepEqual(j.items.map((r) => r.email), ["b@example.com"]);
  assert.ok(j.items[0].decided_at);

  for (const body of [{ email: "a@example.com", decision: "maybe" }, { decision: "approved" }, "x"]) {
    assert.equal((await admin(e, "/api/alpha/admin/decide", { method: "POST", body })).status, 400);
  }
  assert.equal((await admin(e, "/api/alpha/admin/decide", { method: "POST", body: { email: "nobody@example.com", decision: "approved" } })).status, 404);
  assert.equal((await admin(e, "/api/alpha/admin/list", { method: "POST" })).status, 405);
});

test("approval returns the WhatsApp link, and emails only when both secrets are set", async () => {
  const INVITE = "https://chat.whatsapp.com/AbCdEf123";
  const cases = [
    [{}, false], [{ RESEND_API_KEY: "re_test" }, false], [{ ALPHA_WA_INVITE: INVITE }, false], [{ RESEND_API_KEY: "re_test", ALPHA_WA_INVITE: INVITE }, true],
  ];
  for (const [secrets, emailed] of cases) {
    const calls = fakeNet();
    const e = env({ ALPHA_ADMIN_TOKEN: TOKEN, ...secrets });
    await signup(e, good());
    const res = await admin(e, "/api/alpha/admin/decide", { method: "POST", body: { email: "asha@example.com", decision: "approved" } });
    const j = await res.json();
    assert.equal(j.ok, true);
    assert.equal(j.emailed, emailed, JSON.stringify(Object.keys(secrets)));
    const u = new URL(j.wa_link);
    assert.equal(u.origin + u.pathname, "https://wa.me/919876543210");
    const text = u.searchParams.get("text");
    assert.match(text, /Asha/);
    assert.equal(text.includes(INVITE), !!secrets.ALPHA_WA_INVITE);
    assert.equal(calls.length, emailed ? 1 : 0);
    if (emailed) {
      assert.equal(calls[0].url, "https://api.resend.com/emails");
      const sent = JSON.parse(calls[0].init.body);
      assert.equal(sent.from, "ctrl+all <alpha@ctrlall.app>");
      assert.deepEqual(sent.to, ["asha@example.com"]);
      assert.ok(sent.text.includes(INVITE) && sent.text.includes("https://ctrlall.app/download"));
      assert.equal(calls[0].init.headers.Authorization, "Bearer re_test");
    }
    const approved = await (await admin(e, "/api/alpha/admin/list?status=approved")).json();
    assert.equal(approved.items[0].status, "approved");
    assert.match(approved.items[0].wa_link, /^https:\/\/wa\.me\/919876543210\?text=/);
  }
});

test("an email failure does not fail the approval", async () => {
  globalThis.fetch = async () => new Response("no", { status: 500 });
  const e = env({ ALPHA_ADMIN_TOKEN: TOKEN, RESEND_API_KEY: "re_test", ALPHA_WA_INVITE: "https://chat.whatsapp.com/x" });
  await signup(e, good());
  const j = await (await admin(e, "/api/alpha/admin/decide", { method: "POST", body: { email: "asha@example.com", decision: "approved" } })).json();
  assert.equal(j.ok, true);
  assert.equal(j.emailed, false);
});

test("/r/<channel> redirects to /alpha with its campaign tags and counts the visit", async () => {
  for (const [channel, medium] of [["linkedin", "social"], ["ig", "social"], ["x", "social"], ["reddit", "social"], ["wa", "social"], ["yt", "social"], ["hn", "social"], ["ph", "social"], ["email", "email"]]) {
    const e = env();
    const res = await worker.fetch(new Request(`https://ctrlall.app/r/${channel}`), e, ctx());
    assert.equal(res.status, 302, channel);
    assert.equal(res.headers.get("Location"), `https://ctrlall.app/alpha?utm_source=${channel}&utm_medium=${medium}&utm_campaign=alpha`);
    assert.equal(res.headers.get("Set-Cookie"), null);
    assert.deepEqual(e.points.map((p) => p.blobs.slice(0, 5)), [["site_channel_visit", "worker", "worker", "", channel]]);
  }
  const e = env();
  const res = await worker.fetch(new Request("https://ctrlall.app/r/evil"), e, ctx());
  assert.equal(res.headers.get("Location"), "https://ctrlall.app/");
  assert.equal(e.points.length, 0);
});

test("the alpha page, home link and privacy text are in place", () => {
  const page = readFileSync(new URL("./alpha.html", import.meta.url), "utf8");
  for (const s of ['name="website"', 'id="wa_consent"', 'id="news"', "sessionStorage", "document.referrer", "utm_term", "Contact me on WhatsApp about the alpha", "Email me release news", "Thanks. We review every request and send the WhatsApp invite once you&apos;re in."]) assert.ok(page.includes(s), s);
  assert.ok(!/gtag|document\.cookie/.test(page));
  assert.match(readFileSync(new URL("./index.html", import.meta.url), "utf8"), /<a href="\/alpha">Join the alpha &rarr;<\/a>/);
  const privacy = readFileSync(new URL("./privacy.html", import.meta.url), "utf8");
  assert.match(privacy, /<b>Alpha signup\.<\/b>/);
  assert.match(privacy, /<td>Alpha signup form<\/td>/);
});
