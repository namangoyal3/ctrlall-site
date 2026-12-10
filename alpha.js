// Alpha-tester signup: POST /api/alpha (public form), and the admin routes that approve requests.
// KV: alpha:<lowercased email> = record (the list view reads {at, status} from the key metadata),
// rl:alpha:<ip hash>:<hour> = signups counted for that hour. Events carry no personal data.
import { track } from "./analytics.js";
import { readBody } from "./request-body.js";

const RESEND_API = "https://api.resend.com/emails";
const FROM = "ctrl+all <alpha@ctrlall.app>";
const DOWNLOAD = "https://ctrlall.app/download";
const RATE_LIMIT = 5; // accepted signups per IP per hour
const RATE_WINDOW_S = 3600;
const LIST_CAP = 500;
const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"];
const UTM_VALUE = /^[A-Za-z0-9._-]{1,100}$/;
const EMAIL = /^[^\s@<>"',;:()\\]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?\.[A-Za-z]{2,}$/;
const E164 = /^\+[1-9]\d{7,14}$/;
const LINKEDIN_PATH = /^\/in\/[A-Za-z0-9%_.\-]{2,100}\/?$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const STATUSES = ["pending", "approved", "rejected"];
// site_alpha_signup source values (docs/analytics/events.v1.json): the /r/<channel> names.
const SOURCES = new Set(["ig", "yt", "hn", "ph", "reddit", "x", "email", "linkedin", "wa"]);

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = (text) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));

function reply(status, body, extra = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra } });
}
const ADMIN_HEADERS = { "X-Robots-Tag": "noindex, nofollow", "Cache-Control": "no-store" };
const adminReply = (status, body) => reply(status, body, ADMIN_HEADERS);

// ---- validation ----------------------------------------------------------------------------

const text = (v, min, max) => {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s.length >= min && s.length <= max && !CONTROL.test(s) ? s : null;
};

export function normaliseWhatsApp(v) {
  if (typeof v !== "string" || v.length > 40) return null;
  const s = v.replace(/[\s().-]/g, "");
  return E164.test(s) ? s : null;
}

export function normaliseLinkedIn(v) {
  if (typeof v !== "string" || v.length > 200) return null;
  let s = v.trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = "https://" + s;
  let u;
  try { u = new URL(s); } catch { return null; }
  const host = u.hostname.toLowerCase();
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  if (host !== "linkedin.com" && !host.endsWith(".linkedin.com")) return null;
  if (!LINKEDIN_PATH.test(u.pathname)) return null;
  return `https://${host}${u.pathname.replace(/\/$/, "")}`;
}

const referrerHost = (v) => {
  if (typeof v !== "string" || !v || v.length > 2000) return "";
  try { const h = new URL(v).hostname.toLowerCase(); return h.length <= 100 ? h : ""; } catch { return ""; }
};

/** The record fields from a request body, or {field} naming the first one that is wrong. */
export function validateSignup(b) {
  const name = text(b.name, 2, 100);
  if (!name) return { field: "name" };
  const email = typeof b.email === "string" ? b.email.trim().toLowerCase() : "";
  if (email.length > 254 || !EMAIL.test(email)) return { field: "email" };
  const wa = normaliseWhatsApp(b.wa);
  if (!wa) return { field: "wa" };
  const linkedin = normaliseLinkedIn(b.linkedin);
  if (!linkedin) return { field: "linkedin" };
  let use = "";
  if (b.use !== undefined && b.use !== null && b.use !== "") {
    use = text(b.use, 1, 200);
    if (use === null) return { field: "use" };
  }
  if (b.wa_consent !== true) return { field: "wa_consent" };
  if (b.news !== undefined && typeof b.news !== "boolean") return { field: "news" };
  const utm = {};
  if (b.utm !== undefined && b.utm !== null) {
    if (!isObj(b.utm)) return { field: "utm" };
    for (const [k, v] of Object.entries(b.utm)) {
      if (!UTM_KEYS.includes(k) || typeof v !== "string" || !UTM_VALUE.test(v)) return { field: "utm" };
      utm[k] = v;
    }
  }
  if (b.referrer !== undefined && b.referrer !== null && typeof b.referrer !== "string") return { field: "referrer" };
  return { name, email, wa, linkedin, use, news: b.news === true, utm, referrer_host: referrerHost(b.referrer) };
}

// ---- public signup -------------------------------------------------------------------------

async function ipKey(request, env) {
  const ip = request.headers.get("CF-Connecting-IP") || "none";
  // Hashed with a salt, so a KV dump does not list addresses. The key lives one hour.
  const h = hex(await sha256(`alpha-rl:${env.LICENCE_EMAIL_SALT || ""}:${ip}`)).slice(0, 32);
  return `rl:alpha:${h}:${Math.floor(Date.now() / 1000 / RATE_WINDOW_S)}`;
}

async function signup(request, env, ctx, d) {
  if (!d.ORIGINS.has(request.headers.get("Origin"))) return reply(403, { ok: false, error: "origin" });
  let body;
  try {
    const raw = await readBody(request);
    if (raw === null) return reply(413, { ok: false, error: "too_large" });
    body = JSON.parse(raw);
  } catch { return reply(400, { ok: false, error: "bad_json" }); }
  if (!isObj(body)) return reply(400, { ok: false, error: "bad_json" });
  // A bot fills the hidden field. It gets the same answer as a person and nothing is stored.
  if (body.website !== undefined && body.website !== "") return reply(200, { ok: true });
  if (!env.KV) return reply(503, { ok: false, error: "unavailable" });
  const rlKey = await ipKey(request, env);
  const used = Number(await env.KV.get(rlKey)) || 0;
  if (used >= RATE_LIMIT) return reply(429, { ok: false, error: "rate" });
  const v = validateSignup(body);
  if (v.field) return reply(400, { ok: false, error: "invalid", field: v.field });

  const key = `alpha:${v.email}`;
  let old = null;
  try { old = JSON.parse((await env.KV.get(key)) || "null"); } catch {}
  const now = new Date().toISOString();
  const rec = {
    name: v.name, email: v.email, wa: v.wa, linkedin: v.linkedin, use: v.use, news: v.news, utm: v.utm,
    referrer_host: v.referrer_host, at: isObj(old) && old.at ? old.at : now, status: isObj(old) && STATUSES.includes(old.status) ? old.status : "pending",
  };
  if (isObj(old)) {
    rec.updated_at = now;
    if (old.decided_at) rec.decided_at = old.decided_at;
  }
  await env.KV.put(key, JSON.stringify(rec), { metadata: { at: rec.at, status: rec.status } });
  await env.KV.put(rlKey, String(used + 1), { expirationTtl: RATE_WINDOW_S });

  if (v.news) {
    const lead = fetch(env.LEAD_URL || d.LEAD_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: v.email, articleSlug: "ctrlall-alpha", vertical: "ctrlall" }),
    }).then((r) => { if (!r.ok) console.error("alpha lead endpoint", r.status); }).catch((e) => console.error("alpha lead failed", String(e)));
    if (ctx && ctx.waitUntil) ctx.waitUntil(lead); else await lead;
  }
  const src = (v.utm.utm_source || "").toLowerCase();
  track(env, ctx, "site_alpha_signup", { source: !src ? "direct" : SOURCES.has(src) ? src : "other" });
  return reply(200, { ok: true });
}

// ---- admin ---------------------------------------------------------------------------------

/** Constant-time bearer check. Null when allowed, else the response to send. */
async function adminGate(request, env) {
  if (!env.ALPHA_ADMIN_TOKEN) return reply(404, { ok: false, error: "not_found" }, ADMIN_HEADERS);
  const m = /^Bearer (.+)$/.exec(request.headers.get("Authorization") || "");
  // Hash both sides so the comparison always covers 32 bytes, whatever the caller sent.
  const a = new Uint8Array(await sha256(m ? m[1] : ""));
  const b = new Uint8Array(await sha256(String(env.ALPHA_ADMIN_TOKEN)));
  let diff = m ? 0 : 1;
  for (let i = 0; i < 32; i++) diff |= a[i] ^ b[i];
  return diff === 0 ? null : adminReply(401, { ok: false, error: "unauthorized" });
}

const inviteOk = (env) => typeof env.ALPHA_WA_INVITE === "string" && /^https:\/\/\S+$/.test(env.ALPHA_WA_INVITE.trim());

function waLink(rec, env) {
  const first = String(rec.name || "").split(/\s+/)[0] || "there";
  const invite = inviteOk(env) ? ` Join the group: ${env.ALPHA_WA_INVITE.trim()}` : "";
  const msg = `Hi ${first}, you're in the ctrl+all alpha.${invite} Download: ${DOWNLOAD}`;
  return `https://wa.me/${String(rec.wa).replace(/\D/g, "")}?text=${encodeURIComponent(msg)}`;
}

async function sendInvite(env, rec) {
  const link = env.ALPHA_WA_INVITE.trim();
  const first = String(rec.name || "").split(/\s+/)[0] || "there";
  const textBody = `Hi ${first},\n\nYou're in the ctrl+all alpha.\n\nJoin the WhatsApp group: ${link}\nDownload the Mac app: ${DOWNLOAD}\n\nSee you in the group.\nctrl+all\n`;
  const html = `<p>Hi ${esc(first)},</p><p>You're in the ctrl+all alpha.</p><p><a href="${esc(link)}">Join the WhatsApp group</a><br><a href="${DOWNLOAD}">Download the Mac app</a></p><p>See you in the group.<br>ctrl+all</p>`;
  const res = await fetch(RESEND_API, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: FROM, to: [rec.email], subject: "You're in the ctrl+all alpha", text: textBody, html }),
  });
  return res.ok;
}

async function adminList(url, env) {
  const status = url.searchParams.get("status") || "pending";
  if (!STATUSES.includes(status)) return adminReply(400, { ok: false, error: "bad_status" });
  const keys = [];
  let cursor;
  for (let page = 0; page < 20; page++) {
    const r = await env.KV.list({ prefix: "alpha:", cursor });
    keys.push(...r.keys);
    if (r.list_complete || !r.cursor) break;
    cursor = r.cursor;
  }
  const picked = keys
    .filter((k) => k.metadata && k.metadata.status === status)
    .sort((a, b) => String(b.metadata.at).localeCompare(String(a.metadata.at)))
    .slice(0, LIST_CAP);
  const items = [];
  for (let i = 0; i < picked.length; i += 50) {
    const rows = await Promise.all(picked.slice(i, i + 50).map((k) => env.KV.get(k.name)));
    for (const raw of rows) {
      let rec = null;
      try { rec = JSON.parse(raw); } catch {}
      if (isObj(rec) && rec.status === status) items.push(status === "approved" ? { ...rec, wa_link: waLink(rec, env) } : rec);
    }
  }
  items.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return adminReply(200, { ok: true, status, count: items.length, items });
}

async function adminDecide(request, env) {
  let body;
  try {
    const raw = await readBody(request);
    if (raw === null) return adminReply(413, { ok: false, error: "too_large" });
    body = JSON.parse(raw);
  } catch { return adminReply(400, { ok: false, error: "bad_json" }); }
  const email = isObj(body) && typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const decision = isObj(body) ? body.decision : null;
  if (!email || email.length > 254 || (decision !== "approved" && decision !== "rejected")) return adminReply(400, { ok: false, error: "bad_request" });
  const key = `alpha:${email}`;
  let rec = null;
  try { rec = JSON.parse((await env.KV.get(key)) || "null"); } catch {}
  if (!isObj(rec)) return adminReply(404, { ok: false, error: "no_such_request" });
  rec.status = decision;
  rec.decided_at = new Date().toISOString();
  await env.KV.put(key, JSON.stringify(rec), { metadata: { at: rec.at, status: rec.status } });
  if (decision === "rejected") return adminReply(200, { ok: true, status: "rejected" });
  let emailed = false;
  if (env.RESEND_API_KEY && inviteOk(env)) {
    try { emailed = await sendInvite(env, rec); } catch (e) { console.error("alpha invite email failed", String(e)); }
  }
  return adminReply(200, { ok: true, status: "approved", emailed, wa_link: waLink(rec, env) });
}

async function adminPage(env) {
  if (!env.ALPHA_ADMIN_TOKEN) return reply(404, { ok: false, error: "not_found" }, ADMIN_HEADERS);
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
  const csp = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
  return new Response(ADMIN_HTML.replaceAll("__NONCE__", nonce), {
    headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": csp, "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY", ...ADMIN_HEADERS },
  });
}

/** Alpha routes, or null when the path is not one of them. `d` carries worker.js constants. */
export async function alphaRoutes(request, env, ctx, pathname, d) {
  const m = request.method;
  const wrong = (admin) => (admin ? adminReply : reply)(405, { ok: false, error: "method" });
  if (pathname === "/api/alpha") return m === "POST" ? signup(request, env, ctx, d) : wrong(false);
  if (pathname === "/alpha/admin") {
    if (m !== "GET") return wrong(true);
    return adminPage(env);
  }
  if (pathname === "/api/alpha/admin/list" || pathname === "/api/alpha/admin/decide") {
    const deny = await adminGate(request, env);
    if (deny) return deny;
    if (!env.KV) return adminReply(503, { ok: false, error: "unavailable" });
    if (pathname.endsWith("/list")) return m === "GET" ? adminList(new URL(request.url), env) : wrong(true);
    return m === "POST" ? adminDecide(request, env) : wrong(true);
  }
  return null;
}

const ADMIN_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><meta name="color-scheme" content="dark">
<title>Alpha requests</title>
<style nonce="__NONCE__">
:root{--bg:#0b0c0e;--bg-2:#131417;--bg-3:#1a1b1f;--ink:#f5f5f7;--ink-2:#b4b4b9;--ink-3:#8e8e93;--line:rgba(255,255,255,.12);--brand:#ff5b2e;--brand-fill:#ca4622;--ok:#30d158;color-scheme:dark}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.45 -apple-system,BlinkMacSystemFont,"SF Pro Text",Segoe UI,Roboto,sans-serif}
main{width:min(1100px,100% - 32px);margin:32px auto}h1{font-size:28px;letter-spacing:-.03em;margin:0 0 16px}
.bar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:16px}
input,select{height:38px;padding:0 12px;border:1px solid var(--line);border-radius:999px;background:var(--bg-2);color:var(--ink);font:inherit}
button,a.btn{display:inline-flex;align-items:center;height:34px;padding:0 14px;border:1px solid var(--line);border-radius:999px;background:var(--bg-3);color:var(--ink);font:inherit;font-weight:600;cursor:pointer;text-decoration:none}
button.go{background:var(--brand-fill);border-color:var(--brand-fill)}button[disabled]{opacity:.5;cursor:default}
:focus-visible{outline:2px solid var(--brand);outline-offset:2px}
.tbl{overflow-x:auto;border:1px solid var(--line);border-radius:12px}table{border-collapse:collapse;width:100%}
th,td{text-align:left;vertical-align:top;padding:10px 12px;border-bottom:1px solid var(--line);color:var(--ink-2)}th{color:var(--ink);background:var(--bg-2);white-space:nowrap}tr:last-child td{border-bottom:0}
td a{color:var(--ink);text-decoration:underline;text-decoration-color:var(--brand)}.acts{display:flex;gap:6px;flex-wrap:wrap}#msg{color:var(--ink-3);margin:8px 0}.err{color:#ff8a7a!important}
</style></head><body><main>
<h1>Alpha requests</h1>
<div class="bar">
<input id="tok" type="password" placeholder="Admin token" autocomplete="off" aria-label="Admin token" size="28">
<button id="save" class="go" type="button">Use token</button>
<select id="st" aria-label="Status"><option>pending</option><option>approved</option><option>rejected</option></select>
<button id="csv" type="button" disabled>Export CSV</button>
</div>
<p id="msg" role="status"></p>
<div class="tbl"><table><thead><tr><th>Name</th><th>LinkedIn</th><th>WhatsApp</th><th>Use</th><th>Source</th><th>Campaign</th><th>Date</th><th></th></tr></thead><tbody id="rows"></tbody></table></div>
<script nonce="__NONCE__">
(function(){
var $=function(i){return document.getElementById(i)},items=[];
function msg(t,bad){var m=$("msg");m.textContent=t;m.className=bad?"err":""}
function token(){try{return sessionStorage.getItem("alpha_admin")||""}catch(e){return ""}}
function api(path,opt){opt=opt||{};opt.headers=Object.assign({Authorization:"Bearer "+token()},opt.headers||{});return fetch(path,opt).then(function(r){return r.json().then(function(j){return{s:r.status,j:j}})})}
function cell(tr,node){var td=document.createElement("td");td.appendChild(typeof node==="string"?document.createTextNode(node):node);tr.appendChild(td);return td}
function safeHref(u,host){try{var x=new URL(u);return x.protocol==="https:"&&(x.hostname===host||x.hostname.endsWith("."+host))?x.href:""}catch(e){return ""}}
function link(href,label,cls){var a=document.createElement("a");a.textContent=label;a.href=href;a.target="_blank";a.rel="noopener noreferrer";if(cls)a.className=cls;return a}
function decide(rec,decision,btns,tr){
  btns.forEach(function(b){b.disabled=true});
  api("/api/alpha/admin/decide",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email:rec.email,decision:decision})}).then(function(r){
    if(!r.j.ok){btns.forEach(function(b){b.disabled=false});return msg("Failed: "+(r.j.error||r.s),true)}
    var last=tr.lastChild;last.textContent="";
    if(decision==="approved"){var wl=safeHref(r.j.wa_link,"wa.me");if(wl)last.appendChild(link(wl,"Open WhatsApp","btn"));msg(r.j.emailed?"Approved. Invite emailed.":"Approved. No email sent: open WhatsApp to send the invite.")}
    else{last.textContent="Rejected";msg("Rejected.")}
  }).catch(function(){btns.forEach(function(b){b.disabled=false});msg("Network error.",true)});
}
function render(){
  var body=$("rows");body.textContent="";
  items.forEach(function(rec){
    var tr=document.createElement("tr"),u=rec.utm||{};
    cell(tr,rec.name);
    var li=safeHref(rec.linkedin,"linkedin.com");cell(tr,li?link(li,rec.linkedin.replace(/^https:\\/\\/(www\\.)?/,"")):"");
    cell(tr,rec.wa);cell(tr,rec.use||"");cell(tr,u.utm_source||"direct");cell(tr,u.utm_campaign||"");cell(tr,String(rec.at||"").slice(0,10));
    var td=cell(tr,""),st=$("st").value;
    if(st==="pending"){var a=document.createElement("button"),x=document.createElement("button"),w=document.createElement("span");w.className="acts";
      a.textContent="Approve";a.className="go";x.textContent="Reject";a.type=x.type="button";
      a.onclick=function(){decide(rec,"approved",[a,x],tr)};x.onclick=function(){decide(rec,"rejected",[a,x],tr)};
      w.appendChild(a);w.appendChild(x);td.appendChild(w)}
    else if(st==="approved"){var wl=safeHref(rec.wa_link||"","wa.me");if(wl)td.appendChild(link(wl,"Open WhatsApp","btn"))}
    body.appendChild(tr);
  });
  $("csv").disabled=!items.length;
}
function load(){
  if(!token())return msg("Enter the admin token.");
  msg("Loading…");
  api("/api/alpha/admin/list?status="+encodeURIComponent($("st").value)).then(function(r){
    if(r.s===401){try{sessionStorage.removeItem("alpha_admin")}catch(e){}items=[];render();return msg("Wrong token.",true)}
    if(!r.j.ok){return msg("Failed: "+(r.j.error||r.s),true)}
    items=r.j.items;render();msg(items.length+" "+$("st").value+".");
  }).catch(function(){msg("Network error.",true)});
}
function csvCell(v){v=String(v==null?"":v);if(/^[=+\\-@\\t\\r]/.test(v)&&!/^\\+\\d+$/.test(v))v="'"+v;return '"'+v.replace(/"/g,'""')+'"'}
$("csv").onclick=function(){
  var cols=["name","email","wa","linkedin","use","news","utm_source","utm_medium","utm_campaign","utm_content","utm_term","referrer_host","at","status","decided_at"];
  var lines=[cols.join(",")].concat(items.map(function(r){var u=r.utm||{};return cols.map(function(c){return csvCell(c.indexOf("utm_")===0?u[c]:r[c])}).join(",")}));
  var a=document.createElement("a");a.href=URL.createObjectURL(new Blob([lines.join("\\r\\n")],{type:"text/csv"}));a.download="alpha-"+$("st").value+".csv";document.body.appendChild(a);a.click();a.remove();
};
$("save").onclick=function(){try{sessionStorage.setItem("alpha_admin",$("tok").value.trim())}catch(e){}$("tok").value="";load()};
$("st").onchange=load;
load();
})();
</script></main></body></html>`;
