import { BRAND_NAME } from "./brand.ts";

// The look of every email that asks someone to click one thing: an
// invitation, a sign-in link, confirming an address. One layout, so they all
// read as the same product.
//
// Built the way email clients need it: tables, inline styles, a button that is
// a coloured cell around a link (so it survives Outlook), no images to block,
// no scripts. Every piece of text is escaped. The link sits behind the button
// and is not printed in the HTML; the plain-text part, for clients that show
// no HTML, carries it in full.

/** LogaRelay's own colour, when the email is ours rather than a workspace's. */
export const PRODUCT_COLOR = "#c4a7ff";
const INK = "#17131f";
const MUTED = "#6b6577";
const LINE = "#ece8f2";
const CANVAS = "#f6f4f9";

export interface ActionEmail {
  /** Whose email it is: a workspace (its name and brand colour) or the product itself. */
  brand: { name: string; color?: string | null };
  /** The grey line many inboxes show after the subject. */
  preview: string;
  heading: string;
  /** Plain sentences, one paragraph each. */
  body: string[];
  /** Short facts in a panel, such as the workspace and the role. */
  facts?: { label: string; value: string }[];
  /** The one button. */
  action?: { label: string; url: string };
  /** Instead of one button, a row of choices, each its own link: a rating scale. */
  choices?: { label: string; url: string }[];
  /** The small print under the button: how long the link lasts, what to do if it was not expected. */
  note: string;
}

const escape = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** A brand colour we can trust in a style attribute, or ours. */
function safeColor(color: string | null | undefined): string {
  return color && /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : PRODUCT_COLOR;
}

/** Dark text on a light colour, white on a dark one, so the button always reads. */
function textOn(color: string): string {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const luminance = 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  return luminance > 0.36 ? INK : "#ffffff";
}

export function actionEmail(email: ActionEmail): { html: string; text: string } {
  const color = safeColor(email.brand.color);
  const onColor = textOn(color);
  const initial = escape((email.brand.name.trim()[0] ?? "L").toUpperCase());
  const font = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
  const facts = email.facts?.length
    ? `<tr><td style="padding:4px 40px 8px 40px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${CANVAS};border-radius:14px;">
          ${email.facts
            .map(
              (fact, index) => `<tr>
            <td style="padding:${index === 0 ? "16px" : "6px"} 20px ${index === email.facts!.length - 1 ? "16px" : "6px"} 20px;font:500 12px/18px ${font};color:${MUTED};text-transform:uppercase;letter-spacing:0.06em;width:38%;">${escape(fact.label)}</td>
            <td style="padding:${index === 0 ? "16px" : "6px"} 20px ${index === email.facts!.length - 1 ? "16px" : "6px"} 0;font:600 14px/20px ${font};color:${INK};">${escape(fact.value)}</td>
          </tr>`,
            )
            .join("")}
        </table>
      </td></tr>`
    : "";

  const buttons = email.choices?.length
    ? `<tr><td style="padding:20px 40px 8px 40px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
              ${email.choices
                .map(
                  (choice, index) => `<td style="padding:0 ${index === email.choices!.length - 1 ? 0 : 6}px 0 0;" width="${Math.floor(100 / email.choices!.length)}%">
                <a href="${escape(choice.url)}" target="_blank" style="display:block;padding:12px 4px;border:1px solid ${LINE};border-radius:14px;background:${CANVAS};font:600 13px/18px ${font};color:${INK};text-align:center;text-decoration:none;">${escape(choice.label)}</a>
              </td>`,
                )
                .join("")}
            </tr></table>
          </td></tr>`
    : email.action
      ? `<tr><td style="padding:20px 40px 8px 40px;">
            <table role="presentation" cellpadding="0" cellspacing="0"><tr>
              <td style="border-radius:999px;background:${color};">
                <a href="${escape(email.action.url)}" target="_blank" style="display:inline-block;padding:14px 30px;font:600 15px/20px ${font};color:${onColor};text-decoration:none;border-radius:999px;">${escape(email.action.label)}&nbsp;&rarr;</a>
              </td>
            </tr></table>
          </td></tr>`
      : "";

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${escape(email.heading)}</title>
</head>
<body style="margin:0;padding:0;background:${CANVAS};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${escape(email.preview)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${CANVAS};">
  <tr><td align="center" style="padding:40px 16px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
      <tr><td style="padding:0 8px 20px 8px;">
        <table role="presentation" cellpadding="0" cellspacing="0"><tr>
          <td style="width:36px;height:36px;border-radius:10px;background:${color};color:${onColor};font:700 16px/36px ${font};text-align:center;">${initial}</td>
          <td style="padding-left:12px;font:600 16px/20px ${font};color:${INK};">${escape(email.brand.name)}</td>
        </tr></table>
      </td></tr>
      <tr><td style="background:#ffffff;border:1px solid ${LINE};border-radius:24px;overflow:hidden;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr><td style="height:6px;background:${color};font-size:0;line-height:0;">&nbsp;</td></tr>
          <tr><td style="padding:36px 40px 8px 40px;font:700 24px/31px ${font};color:${INK};letter-spacing:-0.01em;">${escape(email.heading)}</td></tr>
          ${email.body.map((paragraph) => `<tr><td style="padding:8px 40px;font:400 15px/24px ${font};color:#3d3747;">${escape(paragraph)}</td></tr>`).join("")}
          ${facts}
${buttons}
          <tr><td style="padding:16px 40px 36px 40px;font:400 13px/20px ${font};color:${MUTED};">${escape(email.note)}</td></tr>
        </table>
      </td></tr>
      <tr><td align="center" style="padding:24px 8px 0 8px;font:400 12px/18px ${font};color:${MUTED};">
        Sent by <span style="font-weight:600;color:${INK};">${escape(BRAND_NAME)}</span>${email.brand.name === BRAND_NAME ? "" : ` for ${escape(email.brand.name)}`}.
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;

  const text = [
    email.heading,
    "",
    ...email.body.flatMap((paragraph) => [paragraph, ""]),
    ...(email.facts?.length ? [...email.facts.map((fact) => `${fact.label}: ${fact.value}`), ""] : []),
    ...(email.choices?.length ? email.choices.flatMap((choice) => [`${choice.label}:`, choice.url, ""]) : []),
    ...(email.action ? [`${email.action.label}:`, email.action.url, ""] : []),
    email.note,
    "",
    `Sent by ${BRAND_NAME}${email.brand.name === BRAND_NAME ? "" : ` for ${email.brand.name}`}.`,
  ].join("\n");
  return { html, text };
}
