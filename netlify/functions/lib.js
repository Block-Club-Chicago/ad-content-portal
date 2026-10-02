/* Shared server logic for the ad-content workflow:
 * draft storage (Netlify Blobs), sanitized email assembly, ActiveCampaign
 * export, and Slack notifications.
 *
 * ActiveCampaign note: the v3 "duplicate campaign" endpoint isn't available on
 * this account, so export builds the campaign with the v1 API (message_add +
 * campaign_create) using the deployed master-template.html for the chrome.
 */

const MAX_BLOCKS = 100;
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
const DEFAULT_LIST_ID = "3";
// Client reviews first, then staff. staff_revising = client asked for changes,
// staff making them; staff_review = ready for final staff review/approval.
const ACTIVE_STATES = ["client_review", "staff_revising", "staff_review"];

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
  if (globalThis.__TEST_STORE) return globalThis.__TEST_STORE;
  let getStore;
  try { ({ getStore } = require("@netlify/blobs")); }
  catch (e) { throw new Error("Netlify Blobs package not installed — the site needs a fresh build (npm install). " + e.message); }

  const opts = { name: "adDrafts", consistency: "strong" };
  if (process.env.BLOBS_SITE_ID && process.env.BLOBS_TOKEN) {
    opts.siteID = process.env.BLOBS_SITE_ID;
    opts.token = process.env.BLOBS_TOKEN;
  }
  try { return getStore(opts); }
  catch (e) { throw new Error("Netlify Blobs not configured. Set BLOBS_SITE_ID and BLOBS_TOKEN env vars in Netlify. " + e.message); }
}
async function saveDraft(d) {
  d.updatedAt = new Date().toISOString();
  const s = store();
  await s.setJSON(d.id, d);
  let idx = (await s.get("__index", { type: "json" })) || [];
  idx = idx.filter((e) => e.id !== d.id);
  idx.push({ id: d.id, businessName: d.businessName, status: d.status, sendDate: d.sendDate || "", createdAt: d.createdAt, updatedAt: d.updatedAt, imagesPurged: !!d.imagesPurged });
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
// Most recently created drafts (all statuses), newest first.
async function listRecent(limit = 50) {
  const idx = (await store().get("__index", { type: "json" })) || [];
  return idx.slice()
    .sort((a, b) => (b.createdAt || b.updatedAt || "").localeCompare(a.createdAt || a.updatedAt || ""))
    .slice(0, limit);
}
// Full index (all drafts) — used by the cleanup job.
async function listAllIndex() {
  return (await store().get("__index", { type: "json" })) || [];
}
// Permanently remove a draft (blob + index entry).
async function deleteDraft(id) {
  const s = store();
  if (s.delete) await s.delete(id);
  let idx = (await s.get("__index", { type: "json" })) || [];
  idx = idx.filter((e) => e.id !== id);
  await s.setJSON("__index", idx);
}
// Flag a draft's images as purged (so cleanup won't reprocess it).
async function markImagesPurged(id) {
  const d = await loadDraft(id);
  if (!d) return;
  d.imagesPurged = true;
  await saveDraft(d);
}

/* ---------- email assembly (authoritative, sanitized) ---------- */
// Turn any email address in already-escaped text into a mailto: link.
// (AC treats mailto links as normal HTML and doesn't click-track them.)
const EMAIL_RE = /([a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,})/g;
function linkifyEmails(escaped, accent) {
  return escaped.replace(EMAIL_RE, '<a href="mailto:$1" style="color:' + accent + ';text-decoration:underline;">$1</a>');
}
// Convert **bold** / *italic* markers in already-escaped text to safe tags.
function mdInline(escaped) {
  return escaped
    .replace(/\*\*(\S[^*]*?\S|\S)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(\S[^*]*?\S|\S)\*/g, "<em>$1</em>");
}

function buildAdHtml(blocks, s, primary, logo) {
  const F = s.fontFamily;
  const lw = s.logoWidth || 180;
  const logoRow = logo
    ? `<tr><td align="center" style="Margin:0;padding:15px 20px 10px;font-size:0px;"><a target="_blank" href="${esc(primary)}"><img src="${esc(logo)}" alt="" width="${lw}" style="display:block;border:0;outline:none;max-width:${lw}px;height:auto;margin:0 auto;"></a></td></tr>`
    : "";
  const rows = (blocks || []).slice(0, MAX_BLOCKS).map((b) => {
    const d = b.data || {};
    if (b.type === "image") {
      const url = safeUrl(d.url); if (!url) return "";
      const link = safeUrl(d.linkUrl) || primary;
      const img = `<img class="adapt-img" src="${esc(url)}" alt="" width="550" style="display:block;width:100%;max-width:550px;height:auto;border:0;outline:none;">`;
      return `<tr><td align="center" style="padding:10px 0;Margin:0;font-size:0px;">${link ? `<a target="_blank" href="${esc(link)}">${img}</a>` : img}</td></tr>`;
    }
    if (b.type === "headline" && d.text) {
      const hlink = safeUrl(d.linkUrl);
      const hi = mdInline(esc(d.text));
      const htext = hlink ? `<a href="${esc(hlink)}" target="_blank" style="color:${s.textColor};text-decoration:none;">${hi}</a>` : hi;
      return `<tr><td align="center" style="Margin:0;padding:10px 20px;"><h1 style="Margin:0;line-height:1.3;mso-line-height-rule:exactly;font-family:${F};font-size:${s.headlineSize}px;font-weight:bold;color:${s.textColor};">${htext}</h1></td></tr>`;
    }
    if (b.type === "text" && d.text) {
      const paras = String(d.text).split(/\n\s*\n/).map((p) =>
        `<p style="Margin:0;mso-line-height-rule:exactly;font-family:${F};line-height:24px;color:${s.textColor};font-size:16px;">${linkifyEmails(mdInline(esc(p)), s.accent).replace(/\n/g, "<br>")}</p>`
      ).join(`<p style="Margin:0;line-height:24px;font-size:16px;"><br></p>`);
      return `<tr><td align="left" style="padding:20px;Margin:0;">${paras}</td></tr>`;
    }
    if (b.type === "button" && d.text) {
      const link = safeUrl(d.url) || primary; if (!link) return "";
      return `<tr><td align="center" style="Margin:0;padding:10px 20px 20px;"><span style="border-width:0px;background:${s.accent};display:block;border-radius:3px;"><a href="${esc(link)}" target="_blank" style="text-decoration:none;mso-line-height-rule:exactly;color:${s.buttonTextColor};font-size:18px;display:block;background:${s.accent};border-radius:3px;font-family:${F};font-weight:bold;line-height:22px;text-align:center;padding:12px 15px;">${esc(d.text)}</a></span></td></tr>`;
    }
    if (b.type === "links" && Array.isArray(d.links)) {
      const ls = d.links.filter((l) => safeUrl(l.url)); if (!ls.length) return "";
      return `<tr><td align="left" style="padding:10px 20px;Margin:0;">${ls.map((l) =>
        `<p style="Margin:0;line-height:24px;font-size:16px;"><a href="${esc(safeUrl(l.url))}" target="_blank" style="font-family:${F};color:${s.accent};font-size:16px;">${esc(l.label || l.url)}</a></p>`).join("")}</td></tr>`;
    }
    if (b.type === "imageText" && (safeUrl(d.url) || d.text)) {
      const url = safeUrl(d.url);
      const link = safeUrl(d.linkUrl) || primary;
      const va = d.valign === "middle" ? "middle" : "top";
      const img = url ? `<img src="${esc(url)}" alt="" width="100%" style="display:block;width:100%;max-width:100%;height:auto;border:0;outline:none;border-radius:4px;">` : "&nbsp;";
      const imgInner = (url && link) ? `<a target="_blank" href="${esc(link)}">${img}</a>` : img;
      const txtInner = d.text
        ? String(d.text).split(/\n\s*\n/).map((p) => `<p style="Margin:0 0 10px;mso-line-height-rule:exactly;font-family:${F};line-height:22px;color:${s.textColor};font-size:16px;">${linkifyEmails(mdInline(esc(p)), s.accent).replace(/\n/g, "<br>")}</p>`).join("")
        : "&nbsp;";
      const imgTd = (pad) => `<td class="sbs-col" width="50%" valign="${va}" style="vertical-align:${va};${pad}">${imgInner}</td>`;
      const txtTd = (pad) => `<td class="sbs-col" width="50%" valign="${va}" style="vertical-align:${va};${pad}">${txtInner}</td>`;
      const rowCells = d.imageSide === "right"
        ? `${txtTd("padding:0 12px 0 0;")}${imgTd("padding:0;")}`
        : `${imgTd("padding:0 12px 0 0;")}${txtTd("padding:0;")}`;
      return `<tr><td style="padding:10px 20px;Margin:0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;"><tr>${rowCells}</tr></table></td></tr>`;
    }
    return "";
  }).join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:${s.bgColor};">${logoRow}${rows}</table>`;
}

function sanitizeDraftInput(p) {
  return {
    businessName: String(p.businessName || "").trim().slice(0, 120),
    subject: String(p.subject || "").trim().slice(0, 150),
    sendDate: String(p.sendDate || "").trim().slice(0, 20), // YYYY-MM-DD (optional)
    accentColor: safeColor(p.accentColor),
    bannerLink: safeUrl(p.bannerLink),
    logoUrl: safeUrl(p.logoUrl),
    logoWidth: Math.min(550, Math.max(80, parseInt(p.logoWidth, 10) || 180)), // 80–550px
    blocks: Array.isArray(p.blocks) ? p.blocks.slice(0, MAX_BLOCKS) : [],
  };
}

/* Format an optional YYYY-MM-DD send date as M/D/YY, no leading zeros
 * (e.g. "8/19/26"). Empty string if unset/bad. */
function formatSendDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || "").trim());
  return m ? `${Number(m[2])}/${Number(m[3])}/${m[1].slice(2)}` : "";
}

/* Capitalize the first letter of every word (articles included), preserving
 * the rest of each word so acronyms/brand casing survive. */
function titleCase(s) {
  return String(s || "").replace(/\S+/g, (w) => w.charAt(0).toUpperCase() + w.slice(1));
}

function plainText(d) {
  const lines = [];
  for (const b of (d.blocks || [])) {
    const x = b.data || {};
    if ((b.type === "headline" || b.type === "text") && x.text) lines.push(String(x.text).replace(/\s+/g, " ").trim());
    if (b.type === "button" && x.text) lines.push(`${x.text}: ${safeUrl(x.url) || safeUrl(d.bannerLink)}`);
  }
  if (!lines.length) lines.push(`A Message For Block Club Readers From ${d.businessName}`);
  lines.push("", "View this email in your browser: %WEBCOPY%");
  return lines.join("\n").slice(0, 8000);
}

async function assembleEmail(d) {
  const s = { ...STYLE, accent: safeColor(d.accentColor), logoWidth: d.logoWidth || 180 };
  const primary = safeUrl(d.bannerLink);
  const adHtml = buildAdHtml(d.blocks, s, primary, safeUrl(d.logoUrl));

  const site = process.env.URL || process.env.DEPLOY_PRIME_URL || process.env.DEPLOY_URL;
  if (!site) throw new Error("Site URL not available (process.env.URL unset) to load the master template.");
  const tr = await fetch(`${site}/master-template.html`);
  if (!tr.ok) throw new Error(`Couldn't load master-template.html from the site (${tr.status})`);
  let html = await tr.text();

  const START = "<!-- AD_CONTENT_START -->", END = "<!-- AD_CONTENT_END -->";
  const si = html.indexOf(START), ei = html.indexOf(END);
  if (si === -1 || ei === -1 || ei < si)
    throw new Error("Template markers AD_CONTENT_START / AD_CONTENT_END not found in master-template.html");
  html = html.slice(0, si + START.length) + "\n" + adHtml + "\n" + html.slice(ei);
  html = html
    .split("%%CLIENT_NAME%%").join(esc(d.businessName))
    .split("%%BANNER_COLOR%%").join(s.accent)
    .split("%%BANNER_LINK%%").join(esc(primary));
  return html;
}

/* ---------- ActiveCampaign v1 API (form-encoded) ---------- */
async function acV1(env, action, params) {
  const url = `${env.AC_BASE_URL}/admin/api.php?api_action=${action}&api_key=${encodeURIComponent(env.AC_API_KEY)}&api_output=json`;
  const body = new URLSearchParams(params).toString();
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "Api-Token": env.AC_API_KEY },
    body,
  });
  const text = await r.text();
  let j = {}; try { j = JSON.parse(text); } catch { /* keep raw */ }
  if (Number(j.result_code) !== 1)
    throw new Error(`ActiveCampaign v1 ${action} failed: ${j.result_message || text.slice(0, 300)} [sent params: ${Object.keys(params).join(", ")}]`);
  return j;
}

function nowSql() { return new Date().toISOString().slice(0, 19).replace("T", " "); }

async function exportToAC(env, d) {
  for (const k of ["AC_BASE_URL", "AC_API_KEY", "AC_FROM_EMAIL"])
    if (!env[k]) throw new Error(`Server not configured for export (${k} missing)`);

  const html = await assembleEmail(d);
  const listId = String(env.AC_LIST_ID || DEFAULT_LIST_ID).trim();
  const stamp = new Date().toISOString().slice(0, 10);

  // 1) Create the message. List assignment (p[ID]) first.
  let m;
  try {
    m = await acV1(env, "message_add", {
      [`p[${listId}]`]: listId,
      format: "html",
      subject: d.subject,
      fromemail: env.AC_FROM_EMAIL,
      fromname: FROM_NAME,
      reply2: REPLY_TO,
      priority: "3",
      charset: "utf-8",
      encoding: "quoted-printable",
      htmlconstructor: "editor",
      html,
      textconstructor: "editor",
      text: plainText(d),
    });
  } catch (err) {
    // Diagnostic: on failure, fetch AC's list catalog so we can see the real
    // list IDs (or whether list access is blocked) in one shot.
    let diag = "";
    try {
      const rr = await fetch(`${env.AC_BASE_URL}/admin/api.php?api_action=list_list&api_key=${encodeURIComponent(env.AC_API_KEY)}&api_output=json&ids=all`, { headers: { "Api-Token": env.AC_API_KEY } });
      diag = " || list_list => " + (await rr.text()).slice(0, 800);
    } catch (e2) { diag = " || list_list request error: " + e2.message; }
    throw new Error(err.message + diag);
  }
  const messageId = m.id || m.message_id;
  if (!messageId) throw new Error("message_add did not return a message id");

  // 2) Create the campaign as a DRAFT (status 0) referencing that message.
  const c = await acV1(env, "campaign_create", {
    type: "single",
    name: `AD: ${d.businessName} (${stamp})`,
    sdate: nowSql(),
    status: "0",
    public: "1",
    tracklinks: "all",
    [`p[${listId}]`]: listId,
    [`m[${messageId}]`]: "100",
  });
  const campaignId = c.id || c.campaign_id;
  if (!campaignId) throw new Error("campaign_create did not return a campaign id");
  return campaignId;
}

/* ---------- Slack ----------
 * Links are rendered as plain mrkdwn hyperlinks (<url|label>), NOT Block Kit
 * buttons. Buttons are interactive components and make Slack ping an app
 * "interactivity URL" we don't run; plain links avoid that entirely. */
async function slack(env, text, buttons) {
  if (!env.SLACK_WEBHOOK_URL) return;
  let blockText = text;
  if (buttons && buttons.length)
    blockText += "\n\n" + buttons.map((b) => `<${b.url}|${b.label}>`).join("   ·   ");
  const fallback = text.replace(/<!here>/g, "@here").replace(/[*_>`|]/g, "");
  await fetch(env.SLACK_WEBHOOK_URL, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: fallback, blocks: [{ type: "section", text: { type: "mrkdwn", text: blockText } }] }),
  }).catch((e) => console.error("Slack post failed:", e.message));
}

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
  ACTIVE_STATES, FROM_NAME, REPLY_TO, DEFAULT_LIST_ID,
  saveDraft, loadDraft, listActive, listRecent, listAllIndex, deleteDraft, markImagesPurged,
  buildAdHtml, sanitizeDraftInput, formatSendDate, titleCase, assembleEmail, exportToAC, slack, lookupSendDate,
};
