/**
 * Receives an ad submission, rebuilds the email HTML server-side (never trusts
 * client HTML), duplicates the master ActiveCampaign campaign, fills the
 * banner tokens, and injects the ad content between the template markers:
 *
 *   <!-- AD_CONTENT_START --> ... <!-- AD_CONTENT_END -->
 *   %%CLIENT_NAME%%  %%BANNER_COLOR%%  %%BANNER_LINK%%
 *
 * Styling is fixed to Block Club's ad template; the client controls only one
 * accent color (banner background, buttons, links) and a destination link
 * that all blank optional links fall back to.
 *
 * The result is a DRAFT campaign in ActiveCampaign named after the advertiser.
 * Nothing is ever sent automatically. From name / reply-to are locked to
 * Block Club Partners / partnerships@blockclubchi.org.
 *
 * Required environment variables (Netlify → Site settings → Environment):
 *   AC_BASE_URL            e.g. https://youraccount.api-us1.com
 *   AC_API_KEY             ActiveCampaign API key (Settings → Developer)
 *   AC_MASTER_CAMPAIGN_ID  ID of the draft campaign built on master-template.html
 *   CLIENT_ACCESS_CODE     Shared code you give advertisers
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

function esc(s) {
  return String(s ?? "").slice(0, 4000)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function safeUrl(u) {
  u = String(u ?? "").trim();
  return URL_RE.test(u) ? u : "";
}
function safeColor(c, fallback = "#e94c21") {
  return /^#[0-9a-fA-F]{3,8}$/.test(String(c ?? "")) ? c : fallback;
}

/** Mirrors buildAdHtml() in index.html — server side is authoritative.
 *  Markup matched to Block Club's production ad emails. */
function buildAdHtml(blocks, s, primary, logo) {
  const F = s.fontFamily;
  const logoRow = logo
    ? `<tr><td align="center" style="Margin:0;padding:15px 20px 10px;font-size:0px;"><a target="_blank" href="${esc(primary)}"><img src="${esc(logo)}" alt="" width="180" style="display:block;border:0;outline:none;max-width:180px;height:auto;"></a></td></tr>`
    : "";
  const rows = blocks.slice(0, MAX_BLOCKS).map((b) => {
    const d = b.data || {};
    if (b.type === "image") {
      const url = safeUrl(d.url);
      if (!url) return "";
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
      const link = safeUrl(d.url) || primary;
      if (!link) return "";
      return `<tr><td align="center" style="Margin:0;padding:10px 20px 20px;"><span style="border-width:0px;background:${s.accent};display:inline-block;border-radius:3px;"><a href="${esc(link)}" target="_blank" style="text-decoration:none;mso-line-height-rule:exactly;color:${s.buttonTextColor};font-size:18px;display:inline-block;background:${s.accent};border-radius:3px;font-family:${F};font-weight:bold;line-height:22px;text-align:center;padding:10px 15px;">${esc(d.text)}</a></span></td></tr>`;
    }
    if (b.type === "links" && Array.isArray(d.links)) {
      const ls = d.links.filter((l) => safeUrl(l.url));
      if (!ls.length) return "";
      return `<tr><td align="left" style="padding:10px 20px;Margin:0;">${ls.map((l) =>
        `<p style="Margin:0;line-height:24px;font-size:16px;"><a href="${esc(safeUrl(l.url))}" target="_blank" style="font-family:${F};color:${s.accent};font-size:16px;">${esc(l.label || l.url)}</a></p>`).join("")}</td></tr>`;
    }
    return "";
  }).join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:${s.bgColor};">${logoRow}${rows}</table>`;
}

async function ac(env, method, path, body) {
  const r = await fetch(`${env.AC_BASE_URL}/api/3${path}`, {
    method,
    headers: { "Api-Token": env.AC_API_KEY, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* keep raw */ }
  if (!r.ok) throw new Error(`ActiveCampaign ${method} ${path} → ${r.status}: ${text.slice(0, 300)}`);
  return json;
}

exports.handler = async (event) => {
  const headers = { "Content-Type": "application/json" };
  if (event.httpMethod !== "POST")
    return { statusCode: 405, headers, body: JSON.stringify({ error: "Method not allowed" }) };

  const env = process.env;
  for (const k of ["AC_BASE_URL", "AC_API_KEY", "AC_MASTER_CAMPAIGN_ID", "CLIENT_ACCESS_CODE"])
    if (!env[k]) return { statusCode: 500, headers, body: JSON.stringify({ error: `Server not configured (${k} missing)` }) };

  let p;
  try { p = JSON.parse(event.body || "{}"); }
  catch { return { statusCode: 400, headers, body: JSON.stringify({ error: "Invalid JSON" }) }; }

  if ((p.accessCode || "") !== env.CLIENT_ACCESS_CODE)
    return { statusCode: 403, headers, body: JSON.stringify({ error: "Invalid access code" }) };

  const businessName = String(p.businessName || "").trim().slice(0, 120);
  const subject = String(p.subject || "").trim().slice(0, 150);
  const primary = safeUrl(p.bannerLink);
  if (!businessName || !subject || !primary || !Array.isArray(p.blocks))
    return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing required fields (business name, subject, destination link)" }) };

  const s = { ...STYLE, accent: safeColor(p.accentColor) };
  const logo = safeUrl(p.logoUrl);
  const adHtml = buildAdHtml(p.blocks, s, primary, logo);

  try {
    // 1. Duplicate the master campaign (stays a draft)
    const copy = await ac(env, "POST", `/campaigns/${env.AC_MASTER_CAMPAIGN_ID}/copy`);
    const newId = copy.newCampaignId;
    if (!newId) throw new Error("Duplicate did not return newCampaignId");

    // 2. Rename the copy so it's easy to find
    const stamp = new Date().toISOString().slice(0, 10);
    await ac(env, "PUT", `/campaigns/${newId}`, {
      campaign: { name: `AD: ${businessName} (${stamp})` },
    }).catch(() => { /* rename is nice-to-have; ignore failure */ });

    // 3. Find the copy's message
    const cm = await ac(env, "GET", `/campaigns/${newId}/campaignMessages`);
    const messageId = cm?.campaignMessages?.[0]?.messageid || cm?.campaignMessages?.[0]?.message;
    if (!messageId) throw new Error("Could not locate message on duplicated campaign");

    // 4. Get its HTML, fill banner tokens, inject ad content between markers
    const msg = await ac(env, "GET", `/messages/${messageId}`);
    let html = msg?.message?.html || "";
    const START = "<!-- AD_CONTENT_START -->", END = "<!-- AD_CONTENT_END -->";
    const si = html.indexOf(START), ei = html.indexOf(END);
    if (si === -1 || ei === -1 || ei < si)
      throw new Error("Template markers AD_CONTENT_START / AD_CONTENT_END not found in master template");
    html = html.slice(0, si + START.length) + "\n" + adHtml + "\n" + html.slice(ei);
    html = html
      .split("%%CLIENT_NAME%%").join(esc(businessName))
      .split("%%BANNER_COLOR%%").join(s.accent)
      .split("%%BANNER_LINK%%").join(esc(primary));

    // 5. Update subject, sender identity, preheader, and HTML
    await ac(env, "PUT", `/messages/${messageId}`, {
      message: {
        subject,
        fromname: FROM_NAME,
        reply2: REPLY_TO,
        preheader_text: `A Message For Block Club Readers From ${businessName}`.slice(0, 150),
        html,
      },
    });

    return {
      statusCode: 200, headers,
      body: JSON.stringify({ ok: true, campaignId: newId }),
    };
  } catch (err) {
    console.error("Submission failed:", err.message, "| advertiser:", businessName);
    return { statusCode: 502, headers, body: JSON.stringify({ error: err.message }) };
  }
};
