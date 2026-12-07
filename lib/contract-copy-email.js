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

// Only plain contract markup is allowed through: no scripts, frames, forms, inline event handlers or javascript: links.
function sanitize(html) {
  return String(html)
    .replace(/<script[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<(iframe|object|embed|form|link|meta)\b[^>]*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '');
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
  try { pdf = await require('./contract-pdf').renderPdf(sanitize(html), { title: `${docName} ${ref}`, ref }); }
  catch (e) { console.error('[contract-copy] pdf', e); return res.status(500).json({ error: 'The contract PDF could not be made.' }); }
  const fileName = `${docName.replace(/\s+/g, '-')}-${ref}.pdf`;
  const htmlContent = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;background:#f6f1e8;font-family:Arial,Helvetica,sans-serif;color:#14211b">
<div style="max-width:560px;margin:0 auto;padding:24px">
<div style="background:#2f5d4c;color:#fffaf0;padding:16px 22px;border-radius:12px 12px 0 0"><div style="font-size:18px;font-weight:bold">Golden Harmonic Memorial Park</div><div style="font-size:13px;opacity:.9">Taytay, Palawan</div></div>
<div style="background:#fff;padding:24px 22px;border-radius:0 0 12px 12px;line-height:1.55;font-size:16px">
<p style="margin:0 0 12px">Hello ${esc(a.name)},</p>
<p style="margin:0 0 12px">Attached is a copy of your <b>${esc(docName)}</b> (reservation ${esc(ref)}) in PDF, for your records.</p>
<p style="margin:0;font-size:13px;color:#4a564f">If anything looks wrong, please contact our office.</p>
</div></div></body></html>`;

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

module.exports = { handle, sanitize };
