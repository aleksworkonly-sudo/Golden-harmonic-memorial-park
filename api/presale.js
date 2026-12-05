// /api/presale.js
//
// Vercel serverless function for the presale of the official site plan (3,696 plots, saved under block "P").
//
//   GET  /api/presale?block=P   -> { taken: [lot numbers already reserved/sold] }
//   POST /api/presale           -> reserves ONE plot, first come first served
//
// Why a server function: the reservation must be atomic (two buyers must never
// get the same plot) and the website's Firestore rules stay closed. The
// Firestore transaction below is the "first come, first served" guarantee.
//
// What a successful POST writes:
//   plots/{BLOCK}_{LOT}        status 'reserved' — same shape the admin Plot
//                              Management screen already reads
//   presaleApplications/{ref}  the buyer's details, plan, payment method
//   counters/presale           running number used for the reference (PS-0001)
//
// Required env var: FIREBASE_SERVICE_ACCOUNT_B64 (already used by send-reminders)

const admin = require('firebase-admin');
const { createPresalePaymentService } = require('../lib/payments/presale-payment');
const { configuration, isCustomerPaymentOrigin, requesterIdentity, sessionCookie } = require('../lib/payments/access-http');
const { createAccessService } = require('../lib/payments/access');
const { PaymentError, requireCondition } = require('../lib/payments/errors');

function getDb() {
  if (!admin.apps.length) {
    const b64 = process.env.FIREBASE_SERVICE_ACCOUNT_B64;
    if (!b64) {
      const err = new Error('FIREBASE_SERVICE_ACCOUNT_B64 is not set in environment variables');
      err.code = 'NO_CRED';
      throw err;
    }
    admin.initializeApp({
      credential: admin.credential.cert(
        JSON.parse(Buffer.from(b64, 'base64').toString('utf8'))
      )
    });
  }
  return admin.firestore();
}

const { STAFF_ONLY, VALOR_FAMILY, PLAN_BLOCK, TOTAL, LEGACY_BLOCKS, DEFAULT_PRICES, SPOT_DISCOUNT, SURCHARGE, TYPE_LABEL, typeOfPlot, plotCode, niceCode } = require('../lib/presale-plan');
const KNOWN_BLOCKS = [PLAN_BLOCK, ...LEGACY_BLOCKS]; // legacy A-D can still be READ (taken list); new reservations are plan plots only
const MAX_PLOTS = 100;     // safety ceiling only (one Firestore transaction must stay small)

// Pre-selling discount applies to spot cash only (see lib/presale-plan.js).
const discOf = (typeId, plan) => (plan === 'cash' ? SPOT_DISCOUNT[typeId] || 0 : 0);
const METHODS = ['cash', 'gcash', 'maya', 'bank', 'cheque', 'paymongo'];

// Valor-family plots: ALL are on sale in the presale (owner's decision, Nov 2026).
// The staff page presale-valor.html can still save a list in settings/presaleValor.open, but it no longer
// holds plots back. To hold some back again, change this function to read that list.
async function valorOpenSet(db) {
  return new Set(valorLots());
}
function valorLots() {
  const out = [];
  for (let n = 1; n <= TOTAL; n++) if (VALOR_FAMILY.includes(typeOfPlot(n))) out.push(n);
  return out;
}

async function priceFor(typeId, db) {
  try {
    const snap = await db.collection('products').doc(typeId).get();
    const p = snap.exists && Number(snap.data().price);
    if (p > 0) return p;
  } catch (e) { /* fall through to default */ }
  return DEFAULT_PRICES[typeId];
}

function clean(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
}

// ---- Confirmation email (Brevo). Best effort: a mail problem must never lose a reservation. ----
const METHOD_LABEL = { cash: 'Cash at our office', gcash: 'GCash', bank: 'Bank transfer', cheque: 'Cheque', paymongo: 'Online (GCash, Maya, card)' };
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const peso = (n) => '\u20B1' + Number(n || 0).toLocaleString('en-PH',{maximumFractionDigits:2});

async function sendConfirmationEmail({ ref, name, email, plots, plan, years, total, monthly, method, baseUrl, depositCentavos }) {
  const apiKey = process.env.BREVO_API_KEY;
  if (!apiKey || !email) return 'unavailable';
  const senderEmail = process.env.SENDER_EMAIL || 'noreply@goldenharmonic.com';
  const senderName = process.env.SENDER_NAME || 'Golden Harmonic Memorial Park';
  const trackUrl = await require('../lib/payments/email-link').mintEmailLink({ db: getDb(), ref, baseUrl, fallback: `${baseUrl}/my-payments?ref=${encodeURIComponent(ref)}` });
  const photoType = plots[0] && ['regular', 'premium', 'corner-premium'].includes(plots[0].typeId) ? plots[0].typeId : 'regular'; // email picture exists for these three types
  const rows = plots.map((p) => `<li><b>${esc(p.plotCode)}</b> &middot; ${esc(TYPE_LABEL[p.typeId] || p.typeId)}</li>`).join('');
  const planLine = plan === 'installment'
    ? `${years} ${years === 1 ? 'year' : 'years'} &middot; ${peso(monthly)} a month`
    : `Spot cash &middot; ${peso(total)}`;
  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>img.ar-photo{max-width:100%!important;height:auto!important}</style></head><body style="margin:0;background:#f6f1e8;font-family:Arial,Helvetica,sans-serif;color:#1f2a26">
<div style="max-width:560px;margin:0 auto;padding:24px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#2f5d4c;border-radius:12px 12px 0 0"><tr>
<td style="padding:14px 0 14px 22px;width:64px" valign="middle"><img src="${esc(baseUrl)}/logo-192.png" width="56" height="56" alt="Golden Harmonic Memorial Park" style="display:block;border-radius:50%;background:#fff"></td>
<td style="padding:14px 22px 14px 14px;color:#fffaf0;font-size:18px;font-weight:bold" valign="middle">Golden Harmonic Memorial Park</td>
</tr></table>
<div style="background:#fff;padding:24px 22px;border-radius:0 0 12px 12px;line-height:1.55;font-size:16px">
<p style="margin-top:0">Hello ${esc(name)},</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
<td valign="top"><p style="margin:0 0 4px">Thank you. Your plot is reserved. Please keep your reference number:</p>
<p style="font-size:28px;font-weight:bold;color:#2f5d4c;margin:6px 0">${esc(ref)}</p></td>

</tr></table>
<img class="ar-photo" src="${esc(baseUrl)}/receipt-plot-${esc(photoType)}.jpg" width="480" alt="${esc(TYPE_LABEL[photoType] || '')} plot" style="display:block;width:100%;max-width:480px;height:auto;border-radius:10px;border:1px solid #e3dccb;margin:12px 0 16px">
<p style="margin-bottom:4px"><b>Your plot${plots.length > 1 ? 's' : ''}</b></p>
<ul style="margin-top:0;padding-left:20px">${rows}</ul>
<p><b>Plan:</b> ${planLine}<br><b>You will pay by:</b> ${esc(METHOD_LABEL[method] || method)}</p>
${Number.isSafeInteger(depositCentavos) ? `<p><b>First payment:</b> ${peso(depositCentavos / 100)}, credited toward your contract total of ${peso(total)}. Your payment is not yet verified.</p>` : ''}
<div style="background:#fff3c9;border:1px solid #d9a62e;border-radius:10px;padding:12px 14px;margin:16px 0">
<b>What happens next:</b> our staff will call you to check your name and address. Your plot stays reserved while we do this. Your reservation is final once we receive your payment.
</div>
<p><a href="${esc(trackUrl)}" style="display:inline-block;background:#2f5d4c;color:#fff;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:bold">Check my payments</a></p>
<p style="font-size:14px;color:#4a564f">Use this link to open your reservation payment access. If it has expired, request a new link using your reservation reference and registered email. Account activation is separate and follows a qualifying verified payment.</p>
</div></div></body></html>`;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 6000);
  try {
    const r = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json', 'api-key': apiKey },
      body: JSON.stringify({
        sender: { name: senderName, email: senderEmail },
        to: [{ email, name }],
        subject: `Your plot reservation ${ref} — Golden Harmonic Memorial Park`,
        htmlContent: html
      }),
      signal: ctl.signal
    });
    if (!r.ok) { console.error('[presale] confirmation email failed', r.status); return 'failed'; }
    return 'accepted';
  } catch (e) {
    console.error('[presale] confirmation email interrupted');
    return 'uncertain';
  } finally { clearTimeout(timer); }
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');

  if (req.method === 'GET' && req.query?.paymentOptions === '1') {
    try { return res.status(200).json(await createPresalePaymentService({db:getDb(),env:process.env}).availability()); }
    catch (_) { return res.status(200).json({gcash:false,maya:false}); }
  }

  let db;
  try {
    db = getDb();
  } catch (err) {
    console.error('[presale] DB initialization error:', err.message);
    return res.status(500).json({ error: 'Server configuration error: ' + err.message });
  }

  if (req.method === 'GET') {
    const block = clean(req.query.block, 2).toUpperCase();
    if (!KNOWN_BLOCKS.includes(block)) return res.status(400).json({ error: 'Unknown block.' });
    const snap = await db.collection('plots').where('blockId', '==', block).get();
    const taken = snap.docs.map((d) => d.data().lotNo).filter((n) => Number.isInteger(n));
    if (block !== PLAN_BLOCK) return res.status(200).json({ block, taken });
    const open = await valorOpenSet(db);
    return res.status(200).json({ block, taken, held: valorLots().filter((n) => !open.has(n)) });
  }

  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });

  let b;
  try {
    const raw = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
    if (Buffer.byteLength(raw) > 32768) return res.status(413).json({error:'Reservation details are too large.'});
    b = JSON.parse(raw);
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Error('body');
  } catch (_) { return res.status(400).json({error:'Send valid reservation details.'}); }
  // Never return a success-shaped response when no reservation was saved.
  if (b.website) return res.status(422).json({ code:'INVALID_RESERVATION_FORM', error:'The reservation form could not be accepted. No reservation was created. Check your details and submit again.' });

  // Public: email the visitor the current price list.
  if (b.action === 'priceList') {
    const r = await require('../lib/price-list').sendPriceList(b, req);
    return res.status(r.status).json(r.body);
  }

  // Staff only: hand out the next Official Receipt number (OR-000001, OR-000002, ...). Never reused.
  if (b.action === 'nextReceipt') {
    let uid;
    try { uid = (await admin.auth().verifyIdToken(String(b.idToken || ''))).uid; } catch (e) { return res.status(401).json({ error: 'Please log in again.' }); }
    const u = await db.collection('users').doc(uid).get();
    if (!u.exists || u.data().disabled === true || !['staff', 'admin', 'superadmin'].includes(u.data().role)) return res.status(403).json({ error: 'Only staff can do this.' });
    const ref = db.collection('counters').doc('officialReceipt');
    const n = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const next = (snap.exists && Number.isInteger(snap.data().n) ? snap.data().n : 0) + 1;
      tx.set(ref, { n: next, updatedAt: Date.now(), updatedBy: uid });
      return next;
    });
    return res.status(200).json({ ok: true, receiptNo: 'OR-' + String(n).padStart(6, '0') });
  }

  // Staff only: let buyers of older (cash / office) reservations open their payment progress online.
  if (b.action === 'enableAccess') {
    let uid;
    try { uid = (await admin.auth().verifyIdToken(String(b.idToken || ''))).uid; } catch (e) { return res.status(401).json({ error: 'Please log in again.' }); }
    const u = await db.collection('users').doc(uid).get();
    if (!u.exists || u.data().disabled === true || !['staff', 'admin', 'superadmin'].includes(u.data().role)) return res.status(403).json({ error: 'Only staff can do this.' });
    const one = b.ref ? String(b.ref).trim().toUpperCase() : '';
    if (one && !/^PS-\d{3,6}$/.test(one)) return res.status(400).json({ error: 'Enter a reference like PS-0042.' });
    const docs = one ? [await db.collection('presaleApplications').doc(one).get()] : (await db.collection('presaleApplications').get()).docs;
    let enabled = 0, skipped = 0, why = '';
    let batch = db.batch(), n = 0;
    for (const d of docs) {
      const x = d.exists ? d.data() : null;
      const ok = x && x.accessVersion === undefined && !x.canonicalBookingId && x.status !== 'cancelled' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(x.email || ''));
      if (!ok) {
        skipped++;
        if (one) why = !x ? 'That reservation was not found.' : x.status === 'cancelled' ? 'That reservation is cancelled.'
          : x.canonicalBookingId ? 'This reservation already has a payment booking (' + String(x.canonicalBookingId).slice(0, 12) + '...); it needs a review, not this button.'
          : x.accessVersion !== undefined ? 'Buyer access is already on for this reservation (version ' + x.accessVersion + ').'
          : 'The reservation has no valid email address.';
        continue;
      }
      batch.update(d.ref, { accessVersion: 1, buyerAccessEnabledAt: Date.now(), buyerAccessEnabledBy: uid });
      enabled++;
      if (++n === 400) { await batch.commit(); batch = db.batch(); n = 0; }
    }
    if (n) await batch.commit();
    return res.status(200).json({ ok: true, enabled, skipped, why });
  }

  // Staff only: choose which Valor-family plots are on sale in the presale.
  if (b.action === 'setValorOpen') {
    const idToken = String(b.idToken || '');
    if (!idToken) return res.status(401).json({ error: 'Please log in again.' });
    let uid;
    try { uid = (await admin.auth().verifyIdToken(idToken)).uid; } catch (e) { return res.status(401).json({ error: 'Please log in again.' }); }
    const u = await db.collection('users').doc(uid).get();
    if (!u.exists || !['admin', 'superadmin'].includes(u.data().role)) return res.status(403).json({ error: 'Admins only.' });
    const valid = new Set(valorLots());
    const open = [...new Set((Array.isArray(b.open) ? b.open : []).map((n) => parseInt(n, 10)).filter((n) => valid.has(n)))].sort((x, y) => x - y);
    await db.collection('settings').doc('presaleValor').set({ open, updatedAt: Date.now(), updatedBy: uid });
    return res.status(200).json({ ok: true, count: open.length });
  }

  // New form sends lots: [{block, lot}]. The old single block + lot is still accepted.
  const rawLots = Array.isArray(b.lots) ? b.lots : [{ block: b.block, lot: b.lot }];
  const wanted = rawLots.slice(0, MAX_PLOTS + 1).map((x) => ({ block: clean(x && x.block, 2).toUpperCase(), lot: parseInt(x && x.lot, 10) }));
  const plan = b.plan === 'installment' ? 'installment' : 'cash';
  const years = plan === 'installment' ? parseInt(b.years, 10) : 0;
  const method = clean(b.method, 10);
  const name = clean(b.name, 120);
  const address = clean(b.address, 240);
  const mobile = clean(b.mobile, 30);
  const customMonthly = Math.round(Number(b.customMonthly) || 0);
  const email = clean(b.email, 120);

  if (!wanted.length || wanted.length > MAX_PLOTS) return res.status(400).json({ error: `You may reserve 1 to ${MAX_PLOTS} plots.` });
  for (const w of wanted) {
    if (w.block !== PLAN_BLOCK) return res.status(400).json({ error: 'The plot map was updated. Please refresh this page and choose your plot again.' });
    if (!Number.isInteger(w.lot) || w.lot < 1 || w.lot > TOTAL) return res.status(400).json({ error: 'That plot number is not valid.' });
  }
  if (new Set(wanted.map((w) => `${w.block}_${w.lot}`)).size !== wanted.length) return res.status(400).json({ error: 'The same plot was chosen twice.' });
  if (plan === 'installment' && !SURCHARGE[years]) return res.status(400).json({ error: 'Please choose a plan of 3 to 10 years.' });
  if (!METHODS.includes(method)) return res.status(400).json({ error: 'Please choose how you will pay.' });
  if (name.length < 3 || address.length < 5 || mobile.replace(/\D/g, '').length < 10 || !/^\S+@\S+\.\S+$/.test(email)) {
    return res.status(400).json({ error: 'Please fill in your name, address, mobile number and email.' });
  }
  if (b.consent !== true) return res.status(400).json({ error: 'Please tick the box to let us contact you.' });

  // The server decides type and price of every plot. The browser's numbers are never trusted.
  const priceCache = {};
  let valorOpen = null;
  const plots = [];
  for (const w of wanted) {
    const typeId = typeOfPlot(w.lot);
    if (!(typeId in priceCache)) priceCache[typeId] = await priceFor(typeId, db);
    if (STAFF_ONLY.includes(typeId)) return res.status(400).json({ error: `${TYPE_LABEL[typeId]} plots have their own down payment. Please ask our staff for assistance.` });
    if (VALOR_FAMILY.includes(typeId)) {
      if (!valorOpen) valorOpen = await valorOpenSet(db);
      if (!valorOpen.has(w.lot)) return res.status(400).json({ error: `${niceCode(plotCode(w.lot))} is not open for sale yet. Please choose another plot.` });
    }
    if (!(priceCache[typeId] > 0)) return res.status(400).json({ error: `${TYPE_LABEL[typeId] || 'This'} plots are not open for online reservation yet. Please call our office.` });
    plots.push({
      blockId: w.block, lotNo: w.lot, typeId, price: priceCache[typeId],
      plotCode: plotCode(w.lot)
    });
  }
  const spot = plots.reduce((n, x) => n + x.price - discOf(x.typeId, 'cash'), 0);                    // spot cash price
  const instBase = plots.reduce((n, x) => n + x.price - discOf(x.typeId, 'installment'), 0);        // base for monthly plans
  const total = plan === 'installment' ? Math.round(instBase * (1 + SURCHARGE[years])) : spot;
  const monthly = plan === 'installment' ? Math.round(total * 100 / (years * 12)) / 100 : 0; // total / months, as on the price list; the 3,000 deposit is credited so the plan finishes a few months early

  // Optional: the buyer may promise to pay MORE than the monthly, never less.
  const manualQr = ['gcash','maya'].includes(method);
  if (!manualQr && plan === 'installment' && customMonthly > 0 && (customMonthly < monthly || customMonthly > total)) {
    return res.status(400).json({ error: 'Your own monthly amount cannot be less than the monthly installment.' });
  }
  const intended = plan === 'installment' && (manualQr || customMonthly >= monthly) ? customMonthly : 0;

  const mobileKey = mobile.replace(/\D/g, '').slice(-10);
  if (['gcash','maya'].includes(method)) {
    try {
      const config = configuration(process.env);
      requireCondition(isCustomerPaymentOrigin(req, process.env), 'INVALID_ORIGIN',
        config.origin ? `This website address cannot submit reservations. Open ${config.origin}/presale and send your details there. No reservation was created.` :
          'The reservation website address is not configured. Please contact the office. No reservation was created.',403);
      requireCondition(/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''),'INVALID_CONTENT_TYPE','Send JSON reservation details.',415);
      const access = createAccessService({db,auth:admin.auth(),rateSecret:process.env.PAYMENT_ACCESS_RATE_SECRET});
      await access.checkTraffic(requesterIdentity(req,process.env));
      const result = await createPresalePaymentService({db,env:process.env}).reserve({requestId:b.requestId,
        plots:plots.map((p)=>({...p,contractBase:p.price-discOf(p.typeId,plan==='cash'?'cash':'installment')})),
        total,monthly,spot,listPrice:plots.reduce((n,p)=>n+p.price,0),
        name,address,mobile,mobileKey,email,plan,years,method,customMonthly:intended},requesterIdentity(req,process.env));
      const {secret,maxAge,...response} = result;
      res.setHeader('Set-Cookie',sessionCookie(secret,maxAge));
      // A confirmation is not a paid receipt or account invitation. Send only on
      // initial creation; replaying the saved request must not send duplicate mail.
      let confirmationEmail = 'not_resent';
      if (!result.duplicate) {
        try {
          confirmationEmail = await sendConfirmationEmail({ ...response, name, email, baseUrl:config.origin });
        } catch (_) { confirmationEmail = 'failed'; }
      }
      return res.status(200).json({ ...response, confirmationEmail });
    } catch (err) {
      if (err instanceof PaymentError) return res.status(err.status).json({code:err.code,error:err.message});
      return res.status(503).json({code:'RESERVATION_UNCERTAIN',error:'Could not confirm the reservation. Retry the same saved request; do not pay or start another reservation.'});
    }
  }
  const plotRefs = plots.map((x) => db.collection('plots').doc(`${x.blockId}_${x.lotNo}`));
  const counterRef = db.collection('counters').doc('presale');

  try {
    const result = await db.runTransaction(async (tx) => {
      const [plotSnaps, counterSnap, dupSnap] = await Promise.all([
        Promise.all(plotRefs.map((r) => tx.get(r))),
        tx.get(counterRef),
        tx.get(db.collection('presaleApplications').where('mobileKey', '==', mobileKey))
      ]);
      // All or nothing: if any one plot is gone, nothing is reserved.
      const goneAt = plotSnaps.findIndex((sn) => sn.exists);
      if (goneAt >= 0) {
        const e = new Error('taken'); e.code = 'TAKEN'; e.plot = plots[goneAt]; throw e;
      }
      if (dupSnap.docs.some((d) => d.data().status !== 'cancelled')) {
        const e = new Error('dup'); e.code = 'DUP'; throw e;
      }
      const reserved = await require('../lib/payments/presale-reference').reserveReference(tx,db,counterSnap);
      const n = reserved.number;
      const ref = reserved.id;
      const now = Date.now();
      const first = plots[0];

      tx.set(counterRef, { n });
      plots.forEach((x, i) => {
        tx.set(plotRefs[i], {
          blockId: x.blockId,
          lotNo: x.lotNo,
          customerId: '',
          status: 'reserved',
          hold: true,
          note: `Presale ${ref} (${name})`,
          presaleRef: ref,
          createdAt: now,
          createdBy: 'presale-web'
        });
      });
      tx.create(reserved.reference, {
        ref, status: 'new', // new -> verified -> paid (or cancelled)
        // first plot kept in the old single-plot fields so older screens still work
        blockId: first.blockId, lotNo: first.lotNo, plotCode: first.plotCode, typeId: first.typeId,
        plots, plotCount: plots.length,
        plan, years, method,
        spotPrice: spot, listPrice: plots.reduce((n, x) => n + x.price, 0), totalPrice: total, monthly, customMonthly: intended, depositPerPlotCentavos:300000, installmentCalculation:'total_over_term_v2',
        name, address, mobile, mobileKey, email,
        accessVersion: 1, // lets the buyer open their payment progress with the emailed link
        paymentReference: '', paymentConfirmedAt: null,
        createdAt: now
      });
      return { ref, plotCode: first.plotCode, typeId: first.typeId };
    });

    const host = req.headers['x-forwarded-host'] || req.headers.host || '';
    const proto = req.headers['x-forwarded-proto'] || 'https';
    await sendConfirmationEmail({
      ref: result.ref, name, email, plots, plan, years, total, monthly, method,
      baseUrl: require('../lib/public-url').publicBaseUrl(process.env.NEXT_PUBLIC_APP_URL, `${proto}://${host}`)
    });

    return res.status(200).json({ ok: true, ref: result.ref, plotCode: result.plotCode, typeId: result.typeId, plots: plots.map((x) => ({ plotCode: x.plotCode, typeId: x.typeId, price: x.price - discOf(x.typeId, plan === 'installment' ? 'installment' : 'cash') })), plan, years, method, total, monthly, spot });
  } catch (err) {
    if (err.code === 'REFERENCE_REVIEW') return res.status(409).json({ error: 'Reservation numbering needs office review. Please contact the office before trying again.' });
    if (err.code === 'TAKEN') return res.status(409).json({ error: 'taken', block: err.plot.blockId, lot: err.plot.lotNo });
    if (err.code === 'DUP') return res.status(409).json({ error: 'dup' });
    console.error('[presale] failed', err);
    return res.status(500).json({ error: 'Something went wrong. Please call us and we will help you.' });
  }
};
