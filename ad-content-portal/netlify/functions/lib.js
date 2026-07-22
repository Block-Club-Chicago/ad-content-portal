/* Shared server logic for the ad-content workflow:
 * draft storage (Netlify Blobs), sanitized email assembly, ActiveCampaign
 * export, and Slack notifications.
 *
 * Draft lifecycle (state machine):
 *   staff_review  -> (staff approve)  -> client_review
 *   client_review -> (client approve) -> exported          [+ AC draft]
 *   client_review -> (client revise)  -> revising
 *   revising      -> (submit note)    -> staff_final
 *   staff_final   -> (staff approve)  -> exported          [+ AC draft]
 *
 * The buildAdHtml here MUST match builder.js on the front end.
 */

const MAX_BLOCKS = 25;
const URL_RE = /^https?:\/\/[^\s"'<>]+$/i;

const STYLE = {
  fontFamily: "helvetica, 'helvetica neue', arial, verdana, sans-serif",
  headlineSize: "28",
  bgColor: "#ffffff",
  textColor: "#000000",
  buttonTextColor: "#ffffff",
};
const FROM_NAME = "Block Club Partners";
const REPLY_TO = "partnerships@blockclubchi.org";
const ACTIVE_STATES = ["staff_review", "client_review", "revising", "staff_final"];

/* ---------- small helpers ---------- */
function esc(s) {
  return String(s ?? "").slice(0, 4000)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function safeUrl(u) { u = String(u ?? "").trim(); return URL_RE.test(u) ? u : ""; }
function safeColor(c, fb = "#e94c21") { return /^#[0-9a-fA-F]{3,8}$/.test(String(c ?? "")) ? c : fb; }
function genId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
function genToken() { return Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2); }
function json(status, obj) { return { statusCode: status, headers: { "Content-Type": "application/json" }, body: JSON.stringify(obj) }; }
function baseUrl(event) {
  const h = event.headers || {};
  const host = h["x-forwarded-host"] || h.host || "localhost";
  const proto = (h["x-forwarded-proto"] || "https").split(",")[0];
  return `${proto}://${host}`;
}

/* ---------- storage (Netlify Blobs, with in-memory test hook) ---------- */
function store() {
  if (globalThis.__TEST_STORE) return globalThis.__TEST_STORE;      // tests inject a Map-backed fake
  let getStore;
  try { ({ getStore } = require("@netlify/blobs")); }
  catch (e) { throw new Error("Netlify Blobs package not installed — the site needs a fresh build (npm install). " + e.message); }

  const opts = { name: "adDrafts", consistency: "strong" };
  // Explicit config (set BLOBS_SITE_ID + BLOBS_TOKEN in Netlify) when the
  // automatic environment configuration isn't available for this function.
  if (process.env.BLOBS_SITE_ID && process.env.BLOBS_TOKEN) {
    opts.siteID = process.env.BLOBS_SITE_ID;
    opts.token = process.env.BLOBS_TOKEN;
  }
  try { return getStore(opts); }
  catch (e) {
    throw new Error("Netlify Blobs not configured. Set BLOBS_SITE_ID and BLOBS_TOKEN env vars in Netlify. " + e.message);
  }
}
async function saveDraft(d) {
  d.updatedAt = new Date().toISOString();
  const s = store();
  await s.setJSON(d.id, d);
  // maintain a lightweight index for autocomplete
  let idx = (await s.get("__index", { type: "json" })) || [];
  idx = idx.filter((e) => e.id !== d.id);
  idx.push({ id: d.id, businessName: d.businessName, status: d.status, updatedAt: d.updatedAt });
  await s.setJSON("__index", idx);
  return d;
}
async function loadDraft(id) {
  if (!id || id === "__index") return null;
  return (await store().get(id, { type: "json" })) || null;
}
async function listActive() {
  const idx = (await store().get("__index", { type: "json" })) || [];
  return idx.filter((e) => ACTIVE_STATES.includes(e.status))
    .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
}

/* ---------- email assembly (authoritative, sanitized) ---------- */
function buildAdHtml(blocks, s, primary, logo) {
  const F = s.fontFamily;
  const logoRow = logo
    ? `<tr><td align="center" style="Margin:0;padding:15px 20px 10px;font-size:0px;"><a target="_blank" href="${esc(primary)}"><img src="${esc(logo)}" alt="" width="180" style="display:block;border:0;outline:none;max-width:180px;height:auto;"></a></td></tr>`
    : "";
  const rows = (blocks || []).slice(0, MAX_BLOCKS).map((b) => {
    const d = b.data || {};
    if (b.type === "image") {
      const url = safeUrl(d.url); if (!url) return "";
      const link = safeUrl(d.linkUrl) || primary;
      const img = `<img class="adapt-img" src="${esc(url)}" alt="" width="550" style="display:block;width:100%;max-width:550px;height:auto;border:0;outline:none;">`;
      return `<tr><td align="center" style="padding:10px 0;Margin:0;font-size:0px;">${link ? `<a target="_blank" href="${esc(link)}">${img}</a>` : img}</td></tr>`;
    }
    if (b.type === "headline" && d.text)
      return `<tr><td align="center" style="Margin:0;padding:10px 20px;"><h1 style="Margin:0;line-height:1.3;mso-line-height-rule:exactly;font-family:${F};font-size:${s.headlineSize}px;font-weight:bold;color:${s.textColor};">${esc(d.text)}</h1></td></tr>`;
    if (b.type === "text" && d.text) {
      const paras = String(d.text).split(/\n\s*\n/).map((p) =>
        `<p style="Margin:0;mso-line-height-rule:exactly;font-family:${F};line-height:24px;color:${s.textColor};font-size:16px;">${esc(p).replace(/\n/g, "<br>")}</p>`
      ).join(`<p style="Margin:0;line-height:24px;font-size:16px;"><br></p>`);
      return `<tr><td align="left" style="padding:20px;Margin:0;">${paras}</td></tr>`;
    }
    if (b.type === "button" && d.text) {
      const link = safeUrl(d.url) || primary; if (!link) return "";
      return `<tr><td align="center" style="Margin:0;padding:10px 20px 20px;"><span style="border-width:0px;background:${s.accent};display:inline-block;border-radius:3px;"><a href="${esc(link)}" target="_blank" style="text-decoration:none;mso-line-height-rule:exactly;color:${s.buttonTextColor};font-size:18px;display:inline-block;background:${s.accent};border-radius:3px;font-family:${F};font-weight:bold;line-height:22px;text-align:center;padding:10px 15px;">${esc(d.text)}</a></span></td></tr>`;
    }
    if (b.type === "links" && Array.isArray(d.links)) {
      const ls = d.links.filter((l) => safeUrl(l.url)); if (!ls.length) return "";
      return `<tr><td align="left" style="padding:10px 20px;Margin:0;">${ls.map((l) =>
        `<p style="Margin:0;line-height:24px;font-size:16px;"><a href="${esc(safeUrl(l.url))}" target="_blank" style="font-family:${F};color:${s.accent};font-size:16px;">${esc(l.label || l.url)}</a></p>`).join("")}</td></tr>`;
    }
    return "";
  }).join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:${s.bgColor};">${logoRow}${rows}</table>`;
}

/* Normalize an incoming draft payload into a clean stored object. */
function sanitizeDraftInput(p) {
  return {
    businessName: String(p.businessName || "").trim().slice(0, 120),
    subject: String(p.subject || "").trim().slice(0, 150),
    accentColor: safeColor(p.accentColor),
    bannerLink: safeUrl(p.bannerLink),
    logoUrl: safeUrl(p.logoUrl),
    blocks: Array.isArray(p.blocks) ? p.blocks.slice(0, MAX_BLOCKS) : [],
  };
}

/* ---------- ActiveCampaign ---------- */
async function ac(env, method, path, body) {
  const r = await fetch(`${env.AC_BASE_URL}/api/3${path}`, {
    method,
    headers: { "Api-Token": env.AC_API_KEY, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let j = {}; try { j = JSON.parse(text); } catch { /* keep raw */ }
  if (!r.ok) throw new Error(`ActiveCampaign ${method} ${path} → ${r.status}: ${text.slice(0, 300)}`);
  return j;
}

async function exportToAC(env, d) {
  const s = { ...STYLE, accent: safeColor(d.accentColor) };
  const primary = safeUrl(d.bannerLink);
  const adHtml = buildAdHtml(d.blocks, s, primary, safeUrl(d.logoUrl));

  const copy = await ac(env, "POST", `/campaigns/${env.AC_MASTER_CAMPAIGN_ID}/copy`);
  const newId = copy.newCampaignId;
  if (!newId) throw new Error("Duplicate did not return newCampaignId");

  const stamp = new Date().toISOString().slice(0, 10);
  await ac(env, "PUT", `/campaigns/${newId}`, { campaign: { name: `AD: ${d.businessName} (${stamp})` } })
    .catch(() => { /* rename is nice-to-have */ });

  const cm = await ac(env, "GET", `/campaigns/${newId}/campaignMessages`);
  const messageId = cm?.campaignMessages?.[0]?.messageid || cm?.campaignMessages?.[0]?.message;
  if (!messageId) throw new Error("Could not locate message on duplicated campaign");

  const msg = await ac(env, "GET", `/messages/${messageId}`);
  let html = msg?.message?.html || "";
  const START = "<!-- AD_CONTENT_START -->", END = "<!-- AD_CONTENT_END -->";
  const si = html.indexOf(START), ei = html.indexOf(END);
  if (si === -1 || ei === -1 || ei < si)
    throw new Error("Template markers AD_CONTENT_START / AD_CONTENT_END not found in master template");
  html = html.slice(0, si + START.length) + "\n" + adHtml + "\n" + html.slice(ei);
  html = html
    .split("%%CLIENT_NAME%%").join(esc(d.businessName))
    .split("%%BANNER_COLOR%%").join(s.accent)
    .split("%%BANNER_LINK%%").join(esc(primary));

  await ac(env, "PUT", `/messages/${messageId}`, {
    message: {
      subject: d.subject,
      fromname: FROM_NAME,
      reply2: REPLY_TO,
      preheader_text: `A Message For Block Club Readers From ${d.businessName}`.slice(0, 150),
      html,
    },
  });
  return newId;
}

/* ---------- Slack ---------- */
async function slack(env, text, buttons) {
  if (!env.SLACK_WEBHOOK_URL) return; // Slack optional; no-op if unset
  const blocks = [{ type: "section", text: { type: "mrkdwn", text } }];
  if (buttons && buttons.length)
    blocks.push({ type: "actions", elements: buttons.map((b) => ({ type: "button", text: { type: "plain_text", text: b.label }, url: b.url, style: b.style })) });
  await fetch(env.SLACK_WEBHOOK_URL, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: text.replace(/[*_>`]/g, ""), blocks }),
  }).catch((e) => console.error("Slack post failed:", e.message));
}

/* Optional: look up a send date for a business name from a published Google
 * Sheet CSV. Expects columns including the business name and a date. Best
 * effort — returns "" on any problem. */
async function lookupSendDate(env, businessName) {
  if (!env.GOOGLE_SHEET_CSV_URL || !businessName) return "";
  try {
    const r = await fetch(env.GOOGLE_SHEET_CSV_URL);
    if (!r.ok) return "";
    const rows = (await r.text()).split(/\r?\n/).map((line) => line.split(","));
    const needle = businessName.trim().toLowerCase();
    for (const cols of rows) {
      if (cols.some((c) => (c || "").trim().toLowerCase() === needle)) {
        const date = cols.find((c) => /\d{1,4}[\/-]\d{1,2}([\/-]\d{1,4})?/.test(c || ""));
        if (date) return date.trim();
      }
    }
  } catch { /* ignore */ }
  return "";
}

module.exports = {
  esc, safeUrl, safeColor, genId, genToken, json, baseUrl,
  ACTIVE_STATES, FROM_NAME, REPLY_TO,
  saveDraft, loadDraft, listActive,
  buildAdHtml, sanitizeDraftInput, exportToAC, slack, lookupSendDate,
};
