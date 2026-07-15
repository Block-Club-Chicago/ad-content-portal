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
      bannerColor: "#86b953", bannerLink: "https://ravenswoodchicago.org/signature-events/ravenswood-on-tap/",
      styles: { fontFamily: "helvetica, 'helvetica neue', arial, verdana, sans-serif", headlineSize: "28", bgColor: "#ffffff", textColor: "#000000", accentColor: "#000000", buttonColor: "#86b953", buttonTextColor: "#ffffff" },
      blocks: [
        { type: "image", data: { url: "https://img.example/logo.png", alt: "logo", linkUrl: "https://client.com" } },
        { type: "headline", data: { text: "Get Ready for Ravenswood On Tap" } },
        { type: "text", data: { text: "Para one line1\nline2\n\nPara two & more" } },
        { type: "button", data: { text: "Buy Presale Tickets", url: "https://eventbrite.com/x" } },
        { type: "links", data: { links: [{ label: "Menu", url: "https://client.com/menu" }] } },
        { type: "text", data: { text: "<script>alert(1)</script>" } },
        { type: "image", data: { url: "javascript:alert(1)" } },
      ]
    })
  });
  console.log("status:", r.statusCode, r.body);
  const html = putBody.message.html;
  const checks = {
    "banner color filled (span + VML)": html.includes("background:#86b953") && html.includes('fillcolor="#86b953"'),
    "client name in banner": html.includes("A Message For Block Club Readers From The Ravenswood Chamber Of Commerce"),
    "banner link filled": html.includes('href="https://ravenswoodchicago.org/signature-events/ravenswood-on-tap/"'),
    "no leftover tokens": !html.includes("%%"),
    "markers preserved": html.includes("AD_CONTENT_START") && html.includes("AD_CONTENT_END"),
    "sample content replaced": !html.includes("Sample ad content"),
    "headline injected": html.includes("Get Ready for Ravenswood On Tap"),
    "paragraph split works": html.includes("Para two &amp; more") && html.includes("line1<br>line2"),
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
  process.exit(pass ? 0 : 1);
})();
