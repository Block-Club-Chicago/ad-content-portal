/* Shared email-preview builder, used by index.html (editor) and review.html
 * (staff/client approval). The email-safe markup here mirrors the authoritative
 * server copy in netlify/functions/lib.js — keep the two in sync. */
(function (global) {
  function esc(s) {
    return (s == null ? "" : String(s))
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  // Fixed Block Club styling; only the accent color is client-adjustable.
  function styleFromAccent(accent) {
    return {
      fontFamily: "helvetica, 'helvetica neue', arial, verdana, sans-serif",
      headlineSize: "28",
      bgColor: "#ffffff",
      textColor: "#000000",
      buttonTextColor: "#ffffff",
      accent: /^#[0-9a-fA-F]{3,8}$/.test(accent || "") ? accent : "#e94c21",
    };
  }

  // Turn any email address in already-escaped text into a mailto: link.
  var EMAIL_RE = /([a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,})/g;
  function linkifyEmails(escaped, accent) {
    return escaped.replace(EMAIL_RE, '<a href="mailto:$1" style="color:' + accent + ';text-decoration:underline;">$1</a>');
  }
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
    const rows = (blocks || []).map((b) => {
      const d = b.data || {};
      if (b.type === "image" && d.url) {
        const link = d.linkUrl || primary;
        const img = `<img class="adapt-img" src="${esc(d.url)}" alt="" width="550" style="display:block;width:100%;max-width:550px;height:auto;border:0;outline:none;">`;
        return `<tr><td align="center" style="padding:10px 0;Margin:0;font-size:0px;">${link ? `<a target="_blank" href="${esc(link)}">${img}</a>` : img}</td></tr>`;
      }
      if (b.type === "headline" && d.text) {
        const hi = mdInline(esc(d.text));
        const htext = d.linkUrl ? `<a href="${esc(d.linkUrl)}" target="_blank" style="color:${s.textColor};text-decoration:none;">${hi}</a>` : hi;
        return `<tr><td align="center" style="Margin:0;padding:10px 20px;"><h1 style="Margin:0;line-height:1.3;mso-line-height-rule:exactly;font-family:${F};font-size:${s.headlineSize}px;font-weight:bold;color:${s.textColor};">${htext}</h1></td></tr>`;
      }
      if (b.type === "text" && d.text) {
        const paras = String(d.text).split(/\n\s*\n/).map((p) =>
          `<p style="Margin:0;mso-line-height-rule:exactly;font-family:${F};line-height:24px;color:${s.textColor};font-size:16px;">${linkifyEmails(mdInline(esc(p)), s.accent).replace(/\n/g, "<br>")}</p>`
        ).join(`<p style="Margin:0;line-height:24px;font-size:16px;"><br></p>`);
        return `<tr><td align="left" style="padding:20px;Margin:0;">${paras}</td></tr>`;
      }
      if (b.type === "button" && d.text) {
        const link = d.url || primary;
        if (!link) return "";
        return `<tr><td align="center" style="Margin:0;padding:10px 20px 20px;"><span style="border-width:0px;background:${s.accent};display:block;border-radius:3px;"><a href="${esc(link)}" target="_blank" style="text-decoration:none;mso-line-height-rule:exactly;color:${s.buttonTextColor};font-size:18px;display:block;background:${s.accent};border-radius:3px;font-family:${F};font-weight:bold;line-height:22px;text-align:center;padding:12px 15px;">${esc(d.text)}</a></span></td></tr>`;
      }
      if (b.type === "links" && Array.isArray(d.links)) {
        const ls = d.links.filter((l) => l.url);
        if (!ls.length) return "";
        return `<tr><td align="left" style="padding:10px 20px;Margin:0;">${ls.map((l) => `<p style="Margin:0;line-height:24px;font-size:16px;"><a href="${esc(l.url)}" target="_blank" style="font-family:${F};color:${s.accent};font-size:16px;">${esc(l.label || l.url)}</a></p>`).join("")}</td></tr>`;
      }
      if (b.type === "imageText" && (d.url || d.text)) {
        const link = d.linkUrl || primary;
        const va = d.valign === "middle" ? "middle" : "top";
        const img = d.url ? `<img src="${esc(d.url)}" alt="" width="100%" style="display:block;width:100%;max-width:100%;height:auto;border:0;outline:none;border-radius:4px;">` : "&nbsp;";
        const imgInner = (d.url && link) ? `<a target="_blank" href="${esc(link)}">${img}</a>` : img;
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

  function titleCase(str) {
    return String(str || "").replace(/\S+/g, function (w) { return w.charAt(0).toUpperCase() + w.slice(1); });
  }

  // Full in-browser preview (chrome + ad content) for a draft object.
  function previewDocHtml(draft) {
    const s = styleFromAccent(draft.accentColor);
    s.logoWidth = draft.logoWidth || 180;
    const bizName = (draft.businessName || "").trim() || "[Your Business]";
    const primary = (draft.bannerLink || "").trim();
    const font = "helvetica,'helvetica neue',arial,verdana,sans-serif";
    return `<body style="margin:0;background:#eeeeee;padding:12px 10px;">
      <style>@media only screen and (max-width:600px){.sbs-col{display:block !important;width:100% !important;padding:0 0 12px 0 !important;}}</style>
      <div style="max-width:550px;margin:0 auto 8px;font:12px/1.4 Arial;color:#666;">
        <b>From:</b> Block Club Partners &lt;partnerships@blockclubchi.org&gt;<br>
        <b>Subject:</b> ${esc(titleCase(draft.subject)) || "<i>(subject line)</i>"}<br>
        <b>Preview text:</b> A Message For Block Club Readers From ${esc(bizName)}
      </div>
      <div style="max-width:550px;margin:0 auto;">
        <div style="text-align:center;padding:12px 20px;font-family:${font};font-size:12px;"><u>View In Browser</u></div>
        <img src="https://content.app-us1.com/Wjwe8/2023/11/20/cea72ffe-3a57-457a-8648-db4ba7fb2ed3.png?id=26186239" alt="Block Club Chicago" style="display:block;width:100%;background:#fff;">
        <div style="background:#fff;padding:0 30px;">
          <div style="background:${s.accent};color:#fff;text-align:center;padding:10px 5px;font-family:${font};font-size:16px;font-weight:bold;line-height:19px;">A Message For Block Club Readers From ${esc(bizName)}</div>
        </div>
        <div style="border-bottom:8px solid #000;background:#fff;">${buildAdHtml(draft.blocks, s, primary, draft.logoUrl)}</div>
        <div style="padding:20px;"><div style="background:#6c6b6b;color:#fff;padding:20px;font-family:${font};font-size:14px;line-height:1.5;"><em>This message was sent on behalf of our advertising partners…</em></div></div>
      </div></body>`;
  }

  function renderPreviewInto(iframeEl, draft) {
    const doc = iframeEl.contentDocument;
    doc.open(); doc.write(previewDocHtml(draft)); doc.close();
  }

  global.Builder = { esc, styleFromAccent, buildAdHtml, previewDocHtml, renderPreviewInto };
})(typeof window !== "undefined" ? window : globalThis);
