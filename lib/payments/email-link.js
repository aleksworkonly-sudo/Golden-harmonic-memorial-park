'use strict';

// One-tap "View my payments" link for emails we send to the buyer.
// The buyer's mailbox is the proof of identity, so the link opens the page directly (no form,
// no extra email). It is reusable for 30 days; each open starts a 14-day signed-in session.
const { randomBytes } = require('node:crypto');
const { hash, fingerprint, validEmail, emailOf, versionOf } = require('./access');

const LINK_MS = 30 * 24 * 60 * 60 * 1000;

// Returns a URL, or `fallback` if the reservation is not eligible / anything goes wrong.
async function mintEmailLink({ db, ref, baseUrl, fallback, now = Date.now }) {
  try {
    const snap = await db.collection('presaleApplications').doc(ref).get();
    const data = snap.exists ? snap.data() : null;
    if (!data || versionOf(data) === null || !validEmail(emailOf(data.email))) return fallback;
    const token = randomBytes(32).toString('base64url');
    const at = now();
    await db.collection('reservationAccess').doc(hash(token)).set({
      ref, accessVersion: data.accessVersion, contactFingerprint: fingerprint(data),
      createdAt: at, expiresAt: at + LINK_MS, consumedAt: null, reusable: true, delivery: 'email'
    });
    return `${baseUrl}/payment-link.html#access=${token}`;
  } catch (_) { return fallback; }
}

module.exports = { mintEmailLink, LINK_MS };
