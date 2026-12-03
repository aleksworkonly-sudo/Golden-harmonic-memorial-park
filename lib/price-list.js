// lib/price-list.js  (public; called from api/presale.js with action 'priceList' so the site stays within Vercel's 12-function limit)
//
// Emails a visitor the park's current price list: spot cash and the monthly amount for every
// plan. Prices are read server-side from the Firestore `products` collection (falling back to
// the standard list), so the page cannot change what is sent.
//
// Env: BREVO_API_KEY (required), FIREBASE_SERVICE_ACCOUNT_B64 (optional, for live prices)
//      PRICELIST_SENDER_EMAIL (default info@goldenharmonicpalawan.com), SENDER_EMAIL (fallback), SENDER_NAME
// The sender address / domain must be verified in Brevo (Senders, Domains & Dedicated IPs).

const BREVO_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';

const TERMS = [
  { label: '3 years', months: 36, s: 0.20 }, { label: '4 years', months: 48, s: 0.25 },
  { label: '5 years', months: 60, s: 0.30 }, { label: '6 years', months: 72, s: 0.35 },
  { label: '7 years', months: 84, s: 0.40 }, { label: '8 years', months: 96, s: 0.45 },
  { label: '9 years', months: 108, s: 0.50 }, { label: '10 years', months: 120, s: 0.55 }
];
const DOWN_PAYMENT = 3000;
const STAFF_ARRANGED = ['family-vault'];
const TIERS = [
  ['regular', 'Regular Plot', 30000], ['premium', 'Premium Plot', 42500], ['corner-premium', 'Corner Premium Plot', 47500],
  ['garden-regular', 'Garden Plot', 37500], ['garden-premium', 'Premium Garden Plot', 47500], ['garden-corner', 'Corner Premium Garden Plot', 57500],
  ['valor', 'Valor Plot', 40000], ['premium-valor', 'Premium Valor Plot', 52500], ['corner-premium-valor', 'Corner Premium Valor Plot', 57500],
  ['family-vault', 'Family Vault', 105000]
];

const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clip = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const peso = (n) => '₱' + Number(n).toLocaleString('en-PH', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/;

async function loadPrices() {
  const list = TIERS.map(([id, name, price]) => ({ id, name, price }));
  try {
    if (!process.env.FIREBASE_SERVICE_ACCOUNT_B64) return list;
    const { getDb } = require('../api/_fb');
    const snap = await getDb().collection('products').get();
    const live = new Map(snap.docs.map((d) => [d.id, Number(d.data().price)]));
    return list.map((t) => (live.get(t.id) > 0 ? { ...t, price: live.get(t.id) } : t));
  } catch (e) {
    console.warn('[price-list] using standard prices:', e.message);
    return list;
  }
}

function buildHtml(first, prices) {
  const th = 'padding:6px 8px;border-bottom:1px solid #e8e0d0;font-size:12px;text-align:right;color:#4a564f;white-space:nowrap';
  const td = 'padding:6px 8px;border-bottom:1px solid #f0ebe0;font-size:12px;text-align:right;color:#1f2a26;white-space:nowrap';
  const head = `<tr><th style="${th};text-align:left">Plot</th><th style="${th}">Spot cash</th>${TERMS.map((t) => `<th style="${th}">${t.label}</th>`).join('')}</tr>`;
  const rows = prices.map((p) => {
    const arranged = STAFF_ARRANGED.includes(p.id);
    const cells = TERMS.map((t) => `<td style="${td}">${arranged ? '&mdash;' : peso(Math.round(p.price * (1 + t.s) * 100 / t.months) / 100)}</td>`).join('');
    return `<tr><td style="${td};text-align:left;font-weight:bold">${esc(p.name)}</td><td style="${td}">${peso(p.price)}</td>${cells}</tr>`;
  }).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#f6f1e8;font-family:Arial,sans-serif"><div style="max-width:720px;margin:0 auto;padding:24px">
<div style="background:#2f5d4c;border-radius:12px 12px 0 0;padding:18px 22px;color:#fffaf0;font-size:18px;font-weight:bold">Golden Harmonic Memorial Park</div>
<div style="background:#fff;padding:24px 22px;border-radius:0 0 12px 12px;line-height:1.55;font-size:15px;color:#1f2a26">
<p style="margin-top:0">Hello ${esc(first || 'there')},</p>
<p>Thank you for your interest in Golden Harmonic Memorial Park in Taytay, Palawan. Here is our current price list.</p>
<div style="overflow-x:auto"><table cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%">${head}${rows}</table></div>
<p style="font-size:13px;color:#4a564f">Monthly amounts are for the whole term, shown per month. A &#8369;${DOWN_PAYMENT.toLocaleString('en-PH')} down payment per plot starts every installment plan, and it is credited to your balance. Family Vault payment terms are arranged with our staff. Prices are in Philippine pesos. <em><strong>Disclaimer:</strong> Prices are subject to change without prior notice due to market fluctuations, supplier adjustments, government regulations, and other circumstances beyond our control.</em></p>
<p>To reserve a plot or ask a question, just reply to this email. No salesperson will call unless you ask.</p>
<p style="margin-bottom:0">Warm regards,<br><strong style="color:#2f5d4c">Golden Harmonic Memorial Park</strong></p>
</div></div></body></html>`;
}

const hits = new Map(); // best-effort per-instance rate limit
function limited(key) {
  const now = Date.now();
  const arr = (hits.get(key) || []).filter((t) => now - t < 3600e3);
  arr.push(now); hits.set(key, arr);
  if (hits.size > 500) hits.clear();
  return arr.length > 5;
}

async function brevo(apiKey, senderEmail, senderName, to, subject, htmlContent) {
  return fetch(BREVO_ENDPOINT, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json', 'api-key': apiKey },
    body: JSON.stringify({ sender: { name: senderName, email: senderEmail }, to: [to], replyTo: { email: senderEmail, name: senderName }, subject, htmlContent })
  });
}

async function sendPriceList(b, req) {
  try {
    const email = clip(b.email, 200).toLowerCase();
    const first = clip(b.firstName, 80).replace(/[<>"]/g, '');
    if (!EMAIL_RE.test(email)) return { status: 400, body: { error: 'Please enter a valid email address.' } };
    const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'x';
    if (limited('ip:' + ip) || limited('em:' + email)) return { status: 429, body: { error: 'Too many requests. Please try again later.' } };

    const apiKey = process.env.BREVO_API_KEY;
    if (!apiKey) return { status: 500, body: { error: 'Email service is not configured.' } };
    const name = process.env.SENDER_NAME || 'Golden Harmonic Memorial Park';
    const primary = process.env.PRICELIST_SENDER_EMAIL || 'info@goldenharmonicpalawan.com';
    const html = buildHtml(first, await loadPrices());
    const to = { email, name: first || email };
    const subject = 'Your Golden Harmonic Memorial Park price list';

    let r = await brevo(apiKey, primary, name, to, subject, html);
    if (!r.ok && process.env.SENDER_EMAIL && process.env.SENDER_EMAIL !== primary) {
      console.error('[price-list] primary sender failed', r.status, await r.text());
      r = await brevo(apiKey, process.env.SENDER_EMAIL, name, to, subject, html);
    }
    if (!r.ok) {
      console.error('[price-list] Brevo', r.status, await r.text());
      return { status: 502, body: { error: 'The email could not be sent.' } };
    }
    return { status: 200, body: { success: true } };
  } catch (e) {
    console.error('[price-list] error', e);
    return { status: 500, body: { error: 'The email could not be sent.' } };
  }
}

module.exports = { sendPriceList };
