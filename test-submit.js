// Local verification harness — not deployed. Run: node test-submit.js
const fs = require("fs");
const h = require("./netlify/functions/submit.js").handler;
Object.assign(process.env, { AC_BASE_URL: "https://x.api-us1.com", AC_API_KEY: "k", AC_MASTER_CAMPAIGN_ID: "1", CLIENT_ACCESS_CODE: "c" });
const templateHtml = fs.readFileSync(__dirname + "/master-template.html", "utf8");
let putBody = null;
global.fetch = async (url, opts) => {
  const method = opts?.method || "GET";
  if (url.includes("/copy")) return { ok: true, status: 200, text: async () => JSON.stringify({ newCampaignId: 217 }) };
  if (url.includes("campaignMessages")) return { ok: true, status: 200, text: async () => JSON.stringify({ campaignMessages: [{ messageid: "56" }] }) };
  if (/messages\/56$/.test(url) && method === "GET") return { ok: true, status: 200, text: async () => JSON.stringify({ message: { html: templateHtml } }) };
  if (/messages\/56$/.test(url) && method === "PUT") { putBody = JSON.parse(opts.body); return { ok: true, status: 200, text: async () => "{}" }; }
  return { ok: true, status: 200, text: async () => "{}" };
};
(async () => {
  const r = await h({
    httpMethod: "POST", body: JSON.stringify({
      accessCode: "c", businessName: "The Ravenswood Chamber Of Commerce",
      subject: "The Beer List Is Here!",
      accentColor: "#86b953",
      bannerLink: "https://ravenswoodchicago.org/signature-events/ravenswood-on-tap/",
      logoUrl: "https://img.example/client-logo.png",
      blocks: [
        { type: "image", data: { url: "https://img.example/hero.png" } },              // no link → primary
        { type: "image", data: { url: "https://img.example/a.png", linkUrl: "https://other.com/x" } },
        { type: "headline", data: { text: "Get Ready for Ravenswood On Tap" } },
        { type: "text", data: { text: "Para one line1\nline2\n\nPara two & more" } },
        { type: "button", data: { text: "Buy Presale Tickets" } },                     // no link → primary
        { type: "button", data: { text: "Other", url: "https://eventbrite.com/x" } },
        { type: "links", data: { links: [{ label: "Menu", url: "https://client.com/menu" }] } },
        { type: "text", data: { text: "<script>alert(1)</script>" } },
        { type: "image", data: { url: "javascript:alert(1)" } },
      ]
    })
  });
  console.log("status:", r.statusCode, r.body);
  const html = putBody.message.html;
  const PRIMARY = "https://ravenswoodchicago.org/signature-events/ravenswood-on-tap/";
  const checks = {
    "accent in banner (span + VML)": html.includes("background:#86b953") && html.includes('fillcolor="#86b953"'),
    "accent on button": html.includes('border-radius:3px;"><a href="https://eventbrite.com/x"') && html.split("background:#86b953").length > 3,
    "accent on link list": html.includes('color:#86b953;font-size:16px;">Menu'),
    "client name in banner": html.includes("A Message For Block Club Readers From The Ravenswood Chamber Of Commerce"),
    "banner link = primary": html.includes(`href="${PRIMARY}"`),
    "logo row present, 180w, linked to primary": html.includes("client-logo.png") && html.includes('width="180"') && html.includes(`<a target="_blank" href="${PRIMARY}"><img src="https://img.example/client-logo.png"`),
    "image w/o link falls back to primary": html.includes(`href="${PRIMARY}"><img class="adapt-img" src="https://img.example/hero.png"`),
    "image w/ link keeps its link": html.includes('href="https://other.com/x"><img class="adapt-img" src="https://img.example/a.png"'),
    "button w/o link falls back to primary": html.includes(`<a href="${PRIMARY}" target="_blank"`),
    "no alt content injected": !html.includes('alt="logo"'),
    "headline black (not accent)": html.includes('font-weight:bold;color:#000000;">Get Ready'),
    "no leftover tokens": !html.includes("%%"),
    "sample content replaced": !html.includes("Sample ad content"),
    "script escaped": !html.includes("<script>"),
    "javascript: URL dropped": !html.includes("javascript:alert"),
    "footer intact": html.includes("%UNSUBSCRIBELINK%") && html.includes("%SENDER-INFO-SINGLELINE%"),
    "view-in-browser intact": html.includes("%WEBCOPY%"),
    "black rule intact": html.includes("border-bottom:8px solid #000000"),
    "subject set": putBody.message.subject === "The Beer List Is Here!",
    "from name fixed": putBody.message.fromname === "Block Club Partners",
    "reply-to fixed": putBody.message.reply2 === "partnerships@blockclubchi.org",
    "preheader auto-set": putBody.message.preheader_text === "A Message For Block Club Readers From The Ravenswood Chamber Of Commerce",
  };
  let pass = true;
  for (const [k, v] of Object.entries(checks)) { console.log((v ? "PASS" : "FAIL"), k); if (!v) pass = false; }

  // missing destination link should be rejected
  const r2 = await h({ httpMethod: "POST", body: JSON.stringify({ accessCode: "c", businessName: "B", subject: "S", blocks: [] }) });
  console.log(r2.statusCode === 400 ? "PASS" : "FAIL", "missing destination link rejected");
  if (r2.statusCode !== 400) pass = false;

  process.exit(pass ? 0 : 1);
})();
