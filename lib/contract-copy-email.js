// Emails the buyer a copy of their Payment Agreement / Spot Cash Contract.
// Called from api/send-ar.js when the request has kind: 'contractCopy' (kept inside that file so the
// project stays within Vercel's 12-function limit on the Hobby plan).
//
//   POST /api/send-ar  { kind:'contractCopy', idToken, ref:'PS-0057', html:'<!doctype html>…' }
//
// Staff only. The recipient is read from the reservation in Firestore, never taken from the browser.
// The contract text is built by the same code that prints it (contract-forms.js); lib/contract-pdf.js turns it into the PDF attachment.

const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MAX_HTML = 300000;
function loadLogo() {
  try { return require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'logo-192.png')); } catch (e) { return null; }
}

// Only plain contract markup is allowed through: no scripts, frames, forms, inline event handlers or javascript: links.
function sanitize(html) {
  return String(html)
    .replace(/<script[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<(iframe|object|embed|form|link|meta)\b[^>]*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '');
}

const peso = (n) => '\u20B1' + (Math.round((Number(n) || 0) * 100) / 100).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function emailHtml({ a, ref, docName, fileName, baseUrl, trackUrl }) {
  const { TYPE_LABEL, relabelCode } = require('./presale-plan');
  const plots = (Array.isArray(a.plots) && a.plots.length ? a.plots : [{ plotCode: a.plotCode, typeId: a.typeId, blockId: a.blockId }])
    .filter((x) => x && (x.plotCode || x.typeId))
    .map((x) => `${esc(TYPE_LABEL[x.typeId] || x.typeId || 'Memorial')} Plot &middot; ${esc(relabelCode(x.plotCode) || '')}`);
  const plan = a.plan === 'cash' ? 'Spot cash' : `Monthly installment${a.years ? `, ${esc(a.years)} ${Number(a.years) === 1 ? 'year' : 'years'}` : ''}`;
  const row = (k, v) => `<tr><td style="padding:9px 0;color:#6b7a70;font-size:14px;width:40%;border-top:1px solid #ece5d6">${k}</td><td style="padding:9px 0;font-size:15px;border-top:1px solid #ece5d6"><b>${v}</b></td></tr>`;
  const rows = [row('Reservation', esc(ref)), plots.length ? row(plots.length > 1 ? 'Plots' : 'Plot', plots.join('<br>')) : '',
    a.totalPrice ? row('Total price', esc(peso(a.totalPrice))) : '', row('Payment plan', plan)].join('');
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#f3ede2;font-family:Arial,Helvetica,sans-serif;color:#14211b">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">Your ${esc(docName)} for reservation ${esc(ref)} is attached as a PDF.</div>
<div style="max-width:600px;margin:0 auto;padding:28px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#2f5d4c;border-radius:14px 14px 0 0"><tr>
<td style="padding:20px 0 18px 24px;width:68px" valign="middle"><img src="${esc(baseUrl)}/logo-192.png" width="60" height="60" alt="Golden Harmonic Memorial Park" style="display:block;border-radius:50%;background:#fff"></td>
<td style="padding:20px 24px 18px 14px;color:#fffaf0" valign="middle"><div style="font-family:Georgia,'Times New Roman',serif;font-size:21px;line-height:1.2">Golden Harmonic</div><div style="font-size:11px;letter-spacing:.18em;opacity:.85;margin-top:3px">MEMORIAL PARK &middot; TAYTAY, PALAWAN</div></td>
</tr></table>
<div style="height:4px;background:#c9a24b"></div>
<div style="background:#fff;padding:30px 26px 26px;border-radius:0 0 14px 14px;line-height:1.6;font-size:16px">
<div style="font-size:11px;letter-spacing:.2em;color:#a07c2c;font-weight:bold">YOUR DOCUMENT</div>
<h1 style="font-family:Georgia,'Times New Roman',serif;font-weight:normal;font-size:27px;line-height:1.25;margin:6px 0 14px;color:#14211b">Your ${esc(docName)} is ready</h1>
<p style="margin:0 0 6px">Hello ${esc(a.name)},</p>
<p style="margin:0 0 18px">Thank you for choosing Golden Harmonic Memorial Park. We have attached a copy of your ${esc(docName)} so you can keep it with your records.</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#faf6ec;border-left:4px solid #2f5d4c;border-radius:6px"><tr><td style="padding:8px 18px 10px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">${rows}</table></td></tr></table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:18px 0 0;border:1px solid #e3dccb;border-radius:10px"><tr>
<td width="52" style="padding:14px 0 14px 16px" valign="middle"><div style="width:38px;height:46px;border-radius:5px;background:#c0392b;color:#fff;font-size:12px;font-weight:bold;text-align:center;line-height:46px">PDF</div></td>
<td style="padding:14px 16px" valign="middle"><div style="font-weight:bold;font-size:15px;word-break:break-all">${esc(fileName)}</div><div style="font-size:13px;color:#6b7a70">Attached to this email &middot; open it on your phone or computer</div></td>
</tr></table>
<p style="margin:24px 0 0"><a href="${esc(trackUrl)}" style="display:inline-block;background:#2f5d4c;color:#fff;text-decoration:none;padding:13px 24px;border-radius:10px;font-weight:bold;font-size:15px">Check my payments</a></p>
<p style="margin:26px 0 0;font-size:14px;color:#4a564f">If anything in the document looks wrong, please contact our office and we will gladly help.</p>
<p style="margin:14px 0 0;font-family:Georgia,'Times New Roman',serif;font-size:16px">With care,<br><b>Golden Harmonic Memorial Park</b></p>
</div>
<p style="margin:16px 8px 0;font-size:12px;line-height:1.6;color:#7b867e;text-align:center">Golden Harmonic Memorial Park<br>Valdez Bldg. Unit 2&amp;3, Purok 4, Brgy. Poblacion, Taytay, Palawan</p>
</div></body></html>`;
}

async function handle(req, res, body, admin) {
  const idToken = String(body.idToken || '');
  const ref = String(body.ref || '').trim().toUpperCase();
  const html = typeof body.html === 'string' ? body.html : '';
  if (!idToken) return res.status(401).json({ error: 'Please log in again.' });
  if (!/^PS-\d{3,6}$/.test(ref)) return res.status(400).json({ error: 'Bad request.' });
  if (!/^<!doctype html>/i.test(html) || html.length > MAX_HTML) return res.status(400).json({ error: 'The contract could not be read. Open it again and retry.' });

  let uid;
  try { uid = (await admin.auth().verifyIdToken(idToken)).uid; }
  catch (e) { return res.status(401).json({ error: 'Please log in again.' }); }
  const db = admin.firestore();
  const u = await db.collection('users').doc(uid).get();
  if (!u.exists || !['staff', 'admin', 'superadmin'].includes(u.data().role)) return res.status(403).json({ error: 'Staff only.' });

  const snap = await db.collection('presaleApplications').doc(ref).get();
  if (!snap.exists) return res.status(404).json({ error: 'Reservation not found.' });
  const a = snap.data();
  const to = String(a.email || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return res.status(400).json({ error: 'This buyer has no valid email address.' });

  const apiKey = process.env.BREVO_API_KEY;
  if (!apiKey) return res.status(500).json({ error: 'Email service not configured (BREVO_API_KEY).' });
  const senderEmail = process.env.SENDER_EMAIL || 'noreply@goldenharmonic.com';
  const senderName = process.env.SENDER_NAME || 'Golden Harmonic Memorial Park';
  const isCash = a.plan === 'cash';
  const docName = isCash ? 'Spot Cash Contract' : 'Payment Agreement';

  let pdf;
  try { pdf = await require('./contract-pdf').renderPdf(sanitize(html), { title: `${docName} ${ref}`, ref, logo: loadLogo() }); }
  catch (e) { console.error('[contract-copy] pdf', e); return res.status(500).json({ error: 'The contract PDF could not be made.' }); }
  const fileName = `${docName.replace(/\s+/g, '-')}-${ref}.pdf`;
  const host = req.headers['x-forwarded-host'] || req.headers.host || '';
  const baseUrl = require('./public-url').publicBaseUrl(process.env.NEXT_PUBLIC_APP_URL, `${req.headers['x-forwarded-proto'] || 'https'}://${host}`);
  let trackUrl = `${baseUrl}/my-payments`;
  try { trackUrl = await require('./payments/email-link').mintEmailLink({ db, ref, baseUrl, fallback: `${baseUrl}/my-payments?ref=${encodeURIComponent(ref)}` }); } catch (e) { /* keep the plain link */ }
  const htmlContent = emailHtml({ a, ref, docName, fileName, baseUrl, trackUrl });

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  let r;
  try {
    r = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json', 'api-key': apiKey },
      body: JSON.stringify({
        sender: { name: senderName, email: senderEmail },
        to: [{ email: to, name: a.name }],
        subject: `Copy of your ${docName} ${ref} — Golden Harmonic Memorial Park`,
        htmlContent,
        attachment: [{ name: fileName, content: pdf.toString('base64') }]
      }),
      signal: ctl.signal
    });
  } finally { clearTimeout(timer); }
  if (!r.ok) {
    console.error('[contract-copy] Brevo', r.status, await r.text());
    return res.status(502).json({ error: 'The email service refused the message. Check the sender in Brevo.' });
  }
  return res.status(200).json({ ok: true, to });
}

module.exports = { handle, sanitize, emailHtml };
