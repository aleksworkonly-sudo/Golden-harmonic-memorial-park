// The address buyers should see in emails (buttons, QR codes, images).
// Preview/Vercel addresses (*.vercel.app) and localhost are skipped on purpose: the payment page only
// works on the real site, so an email link pointing at them would show "Open payment access from the park website".
const CANONICAL = 'https://layamp.com';

function clean(value) {
  try {
    const u = new URL(String(value || ''));
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    if (/\.vercel\.app$/i.test(u.hostname) || u.hostname === 'localhost') return '';
    return u.origin;
  } catch (e) { return ''; }
}

// publicBaseUrl(env value, request origin, ...) -> first usable address, else the real site.
function publicBaseUrl(...candidates) {
  for (const c of candidates) { const o = clean(c); if (o) return o; }
  return CANONICAL;
}

module.exports = { publicBaseUrl, CANONICAL };
