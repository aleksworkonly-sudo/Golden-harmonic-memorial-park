// Emails the buyer a copy of their Payment Agreement / Spot Cash Contract.
// Called from api/send-ar.js when the request has kind: 'contractCopy' (kept inside that file so the
// project stays within Vercel's 12-function limit on the Hobby plan).
//
//   POST /api/send-ar  { kind:'contractCopy', idToken, ref:'PS-0057', html:'<!doctype html>…' }
//
// Staff only. The recipient is read from the reservation in Firestore, never taken from the browser.
// The contract text is built by the same code that prints it (contract-forms.js), so the email matches the printout.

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

  const banner = `<div style="font-family:Arial,sans-serif;max-width:720px;margin:0 auto 18px;padding:14px 16px;background:#f1f8ec;border:1px solid #cfe3c3;border-radius:8px;color:#14211b;font-size:15px;line-height:1.5">
<b>Golden Harmonic Memorial Park</b><br>Hello ${esc(a.name)}, here is a copy of your ${esc(docName)} (reservation ${esc(ref)}) for your records. If anything looks wrong, please contact our office.</div>`;
  const clean = sanitize(html);
  const htmlContent = /<body[^>]*>/i.test(clean) ? clean.replace(/<body[^>]*>/i, (m) => m + banner) : banner + clean;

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
        htmlContent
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
