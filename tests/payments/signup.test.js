'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAccessService } = require('../../lib/payments/access');
const { MemoryFirestore } = require('./memory-firestore');

function fixture() {
  const time = Date.parse('2026-12-14T04:00:00Z');
  const db = new MemoryFirestore({
    'presaleApplications/PS-0001': { name: 'Test Buyer', email: 'buyer@example.test', mobileKey: '9123456789', accessVersion: 1,
      plan: 'installment', years: 1, totalPrice: 27500, monthly: 2292, status: 'new', plots: [{ plotCode: 'A-0001' }],
      payments: [{ amount: 5000, date: time - 86400000, ref: 'RC-1', method: 'cash' }] },
    'presaleApplications/PS-0002': { name: 'Other Buyer', email: 'other@example.test', mobileKey: '9987654321', accessVersion: 1, totalPrice: 22000, payments: [] },
    'customers/c1': { authUid: 'portal-user', firstName: 'Portal', plan: { totalPrice: 27500, tierName: 'Regular Plot' }, payments: [] }
  });
  // Tiny stand-in for Firebase Auth: users by uid, ID tokens are just the uid.
  const users = new Map([['staff-1', { uid: 'staff-1', email: 'staff@example.test', emailVerified: false, password: 'staff-original' }]]);
  let next = 0;
  const auth = {
    verifyIdToken: async (token, revoked) => {
      assert.equal(revoked, true);
      const user = users.get(token);
      if (!user) { const error = new Error('bad'); error.code = 'auth/invalid-id-token'; throw error; }
      return { uid: user.uid, email: user.email, email_verified: user.emailVerified };
    },
    createUser: async ({ email, password, emailVerified }) => {
      if ([...users.values()].some((user) => user.email === email)) { const error = new Error('exists'); error.code = 'auth/email-already-exists'; throw error; }
      const user = { uid: `buyer-${++next}`, email, password, emailVerified };
      users.set(user.uid, user);
      return user;
    },
    getUserByEmail: async (email) => [...users.values()].find((user) => user.email === email),
    updateUser: async (uid, patch) => { Object.assign(users.get(uid), patch); return users.get(uid); }
  };
  const core = createAccessService({ db, auth, origin: 'https://park.example.test', rateSecret: 'test-only-rate-secret-32-characters',
    now: () => time, sendLink: async () => {} });
  const signup = (overrides = {}) => core.signup({ reference: 'PS-0001', email: 'buyer@example.test', password: 'a-good-password', requester: 'test-client', ...overrides });
  const verify = (uid) => { users.get(uid).emailVerified = true; };
  return { db, core, users, signup, verify };
}

const rejects = (promise, code) => assert.rejects(promise, (error) => error.code === code);

test('sign-up creates an unconfirmed login linked to the reservation; nothing shows until the email is confirmed', async () => {
  const { core, users, signup, verify, db } = fixture();
  assert.deepEqual(await signup(), { ok: true });
  const uid = [...users.keys()].find((id) => id.startsWith('buyer-'));
  assert.equal(users.get(uid).emailVerified, false);
  assert.equal(db.read(`buyerAccounts/${uid}`).email, 'buyer@example.test');
  assert.deepEqual(await core.accountList({ idToken: uid }), []);
  await rejects(core.accountSummary({ idToken: uid, customerId: 'PS-0001' }), 'EMAIL_UNVERIFIED');
  verify(uid);
  assert.deepEqual(await core.accountList({ idToken: uid }), [{ id: 'PS-0001', label: 'Reservation PS-0001' }]);
  const summary = await core.accountSummary({ idToken: uid, customerId: 'PS-0001' });
  assert.equal(summary.kind, 'presale');
  assert.equal(summary.id, 'PS-0001');
  assert.equal(summary.name, 'Test Buyer');
});

test('a wrong email or an unknown code creates nothing and gives the same answer', async () => {
  const { signup, users, db } = fixture();
  await rejects(signup({ email: 'attacker@example.test' }), 'SIGNUP_NOT_MATCHED');
  await rejects(signup({ reference: 'PS-9999' }), 'SIGNUP_NOT_MATCHED');
  await rejects(signup({ reference: 'PS-0002' }), 'SIGNUP_NOT_MATCHED');
  assert.equal(users.size, 1);
  assert.equal(db.count('buyerAccounts'), 0);
});

test('sign-up checks the form fields', async () => {
  const { signup } = fixture();
  await rejects(signup({ password: 'short' }), 'INVALID_REQUEST');
  await rejects(signup({ email: 'not-an-email' }), 'INVALID_REQUEST');
  await rejects(signup({ reference: 'GH-000147' }), 'INVALID_REQUEST');
});

test('an existing staff or portal login is never taken over, even when the reservation email matches', async () => {
  const { signup, users, db } = fixture();
  users.get('staff-1').email = 'buyer@example.test';
  await rejects(signup({ password: 'attacker-password' }), 'ACCOUNT_EXISTS');
  assert.equal(users.get('staff-1').password, 'staff-original');
  assert.equal(db.count('buyerAccounts'), 0);
});

test('an unconfirmed sign-up can be restarted, a confirmed one cannot', async () => {
  const { signup, users, verify } = fixture();
  await signup({ password: 'first-password' });
  const uid = [...users.keys()].find((id) => id.startsWith('buyer-'));
  await signup({ password: 'second-password' });
  assert.equal(users.get(uid).password, 'second-password');
  assert.equal([...users.keys()].filter((id) => id.startsWith('buyer-')).length, 1);
  verify(uid);
  await rejects(signup({ password: 'third-password' }), 'ACCOUNT_EXISTS');
  assert.equal(users.get(uid).password, 'second-password');
});

test('one buyer cannot read another buyer reservation', async () => {
  const { core, users, signup, verify } = fixture();
  await signup();
  const uid = [...users.keys()].find((id) => id.startsWith('buyer-'));
  verify(uid);
  await signup({ reference: 'PS-0002', email: 'other@example.test' });
  const other = [...users.keys()].find((id) => id.startsWith('buyer-') && id !== uid);
  verify(other);
  await rejects(core.accountSummary({ idToken: other, customerId: 'PS-0001' }), 'FORBIDDEN');
  await rejects(core.accountSummary({ idToken: 'staff-1', customerId: 'PS-0001' }), 'EMAIL_UNVERIFIED');
});

test('access ends when the office changes the email on the reservation', async () => {
  const { core, users, signup, verify, db } = fixture();
  await signup();
  const uid = [...users.keys()].find((id) => id.startsWith('buyer-'));
  verify(uid);
  const original = db.read('presaleApplications/PS-0001');
  db.put('presaleApplications/PS-0001', { ...original, email: 'new-owner@example.test' });
  assert.deepEqual(await core.accountList({ idToken: uid }), []);
  await rejects(core.accountSummary({ idToken: uid, customerId: 'PS-0001' }), 'FORBIDDEN');
  db.put('presaleApplications/PS-0001', { ...original, accessVersion: 2 });
  await rejects(core.accountSummary({ idToken: uid, customerId: 'PS-0001' }), 'FORBIDDEN');
});

test('repeated attempts on one reservation are limited', async () => {
  const { signup } = fixture();
  for (let i = 0; i < 5; i++) await rejects(signup({ email: `guess${i}@example.test`, requester: `client-${i}` }), 'SIGNUP_NOT_MATCHED');
  await rejects(signup({ requester: 'client-9' }), 'RATE_LIMITED');
});

test('existing customer accounts still list and open as before', async () => {
  const { core, users } = fixture();
  users.set('portal-user', { uid: 'portal-user', email: 'portal@example.test', emailVerified: false });
  assert.deepEqual(await core.accountList({ idToken: 'portal-user' }), [{ id: 'c1', label: 'Regular Plot' }]);
  const summary = await core.accountSummary({ idToken: 'portal-user', customerId: 'c1' });
  assert.equal(summary.kind, 'customer');
});

test('the sign-up request works over HTTP, takes only its own fields, and shows no private data', async () => {
  const { createAccessHandler } = require('../../lib/payments/access-http');
  const origin = 'https://park.example.test';
  const env = { PAYMENT_ACCESS_ENABLED: 'true', PAYMENT_ACCESS_ORIGIN: origin,
    PAYMENT_ACCESS_RATE_SECRET: 'test-only-secret-at-least-32-characters', BREVO_API_KEY: 'k', SENDER_EMAIL: 'office@example.test' };
  const { db } = fixture();
  const created = [];
  const auth = { createUser: async (input) => { created.push(input); return { uid: 'buyer-http' }; } };
  const handler = createAccessHandler({ env, services: () => ({ db, auth }), sender: async () => {}, sleep: async () => {}, minimumRequestMs: 0 });
  const call = async (body) => {
    const req = { method: 'POST', body, headers: { origin, 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' } };
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(code) { this.code = code; return this; }, json(data) { this.body = data; return this; } };
    await handler(req, res);
    return res;
  };
  const ok = await call({ action: 'signup', reference: 'PS-0001', email: 'buyer@example.test', password: 'a-good-password' });
  assert.equal(ok.code, 200);
  assert.deepEqual(ok.body, { ok: true });
  assert.equal(created.length, 1);
  const wrong = await call({ action: 'signup', reference: 'PS-0001', email: 'nobody@example.test', password: 'a-good-password' });
  assert.equal(wrong.code, 400);
  assert.equal(JSON.stringify(wrong.body).includes('buyer@example.test'), false);
  const extra = await call({ action: 'signup', reference: 'PS-0001', email: 'buyer@example.test', password: 'a-good-password', role: 'admin' });
  assert.equal(extra.code, 400);
  assert.equal(extra.headers['Cache-Control'], 'no-store');
});
