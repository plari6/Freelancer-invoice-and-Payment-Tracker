import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';
import { createServer, signGeneric, verifySignature } from '../src/server.js';

let base;
let http;
let ctx;
const SECRET = 'whsec_test';
const env = { PAYMENT_WEBHOOK_SECRET: `old_secret,${SECRET}`, STRIPE_WEBHOOK_SECRET: SECRET, API_TOKEN: 'tok_123' };

before(async () => {
  ctx = setup({ today: '2026-03-20' });
  ctx.inv = ctx.app.createInvoice({ client: ctx.client.id, items: [{ description: 'Work', quantity: 1, unitPrice: 500 }], markSent: true, issueDate: '2026-03-01' });
  ctx.inv2 = ctx.app.createInvoice({ client: ctx.client.id, items: [{ description: 'More', quantity: 1, unitPrice: 300 }], markSent: true, issueDate: '2026-03-01' });
  const server = createServer(ctx.app, { env, log: () => {} });
  await new Promise((r) => (http = server.listen(0, '127.0.0.1', r)));
  base = `http://127.0.0.1:${http.address().port}`;
});
after(() => http?.close());

const post = (path, body, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });

test('signature helper: rotation, tamper, replay window', () => {
  const body = '{"a":1}';
  const h = signGeneric(body, SECRET);
  assert.equal(verifySignature(body, h, ['other', SECRET]).ok, true);
  assert.equal(verifySignature(body + ' ', h, [SECRET]).reason, 'signature mismatch');
  const old = signGeneric(body, SECRET, Math.floor(Date.now() / 1000) - 3600);
  assert.equal(verifySignature(body, old, [SECRET]).reason, 'timestamp outside tolerance');
  assert.equal(verifySignature(body, '', [SECRET]).reason, 'missing signature');
});

test('generic payment webhook: verified, recorded once, unknown invoices acknowledged', async () => {
  const body = JSON.stringify({ id: 'evt_1', invoice: ctx.inv.number, amount: '500.00', currency: 'USD', reference: 'pp_123', method: 'paypal' });
  let res = await post('/webhooks/payment', body, { 'x-invtrack-signature': 'v1=deadbeef,t=1' });
  assert.equal(res.status, 401);
  res = await post('/webhooks/payment', body, { 'x-invtrack-signature': signGeneric(body, SECRET) });
  const j = await res.json();
  assert.equal(res.status, 200);
  assert.equal(j.fullyPaid, true);
  res = await post('/webhooks/payment', body, { 'x-invtrack-signature': signGeneric(body, SECRET) });
  assert.equal((await res.json()).duplicate, true);
  assert.equal(ctx.app.getInvoice(ctx.inv.id).invoice.payments.length, 1);
  const unknown = JSON.stringify({ id: 'evt_2', invoice: 'NOPE-1', amount: 1 });
  res = await post('/webhooks/payment', unknown, { 'x-invtrack-signature': signGeneric(unknown, SECRET) });
  assert.equal((await res.json()).skipped, 'invoice_not_found');
});

test('stripe webhook: checkout.session.completed marks the invoice paid; currency mismatch is skipped', async () => {
  const mk = (id, currency) => JSON.stringify({ id, type: 'checkout.session.completed', data: { object: { id: 'cs_1', payment_status: 'paid', amount_total: 30000, currency, client_reference_id: ctx.inv2.number, payment_intent: `pi_${id}`, created: 1773964800 } } });
  let body = mk('evt_eur', 'eur');
  let res = await post('/webhooks/stripe', body, { 'stripe-signature': signGeneric(body, SECRET) });
  assert.match((await res.json()).skipped, /mismatch/);
  body = mk('evt_ok', 'usd');
  res = await post('/webhooks/stripe', body, { 'stripe-signature': signGeneric(body, SECRET) });
  const j = await res.json();
  assert.equal(j.fullyPaid, true);
  assert.equal(ctx.app.getInvoice(ctx.inv2.id).state.status, 'paid');
  body = JSON.stringify({ id: 'evt_x', type: 'customer.created', data: { object: {} } });
  res = await post('/webhooks/stripe', body, { 'stripe-signature': signGeneric(body, SECRET) });
  assert.equal((await res.json()).skipped, 'ignored_event');
});

test('API: bearer auth, create, list, pdf, aging', async () => {
  let res = await fetch(`${base}/api/invoices`);
  assert.equal(res.status, 401);
  const auth = { authorization: 'Bearer tok_123' };
  res = await post('/api/invoices', JSON.stringify({ client: 'ada@client.test', items: [{ description: 'API item', quantity: 2, unitPrice: 50 }] }), auth);
  assert.equal(res.status, 201);
  const created = await res.json();
  assert.equal(created.total, 10000);
  assert.equal(created.status, 'draft');
  res = await fetch(`${base}/api/invoices/${created.number}/pdf`, { headers: auth });
  assert.equal(res.headers.get('content-type'), 'application/pdf');
  assert.equal(Buffer.from(await res.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
  res = await post(`/api/invoices/${created.number}/pause`, '{}', auth);
  assert.equal((await res.json()).remindersPaused, true);
  res = await fetch(`${base}/api/reports/aging`, { headers: auth });
  const aging = await res.json();
  assert.equal(aging.currencies[0].currency, 'USD');
  res = await post('/api/invoices', JSON.stringify({ client: 'nobody', items: [] }), auth);
  assert.equal(res.status, 404);
  res = await fetch(`${base}/health`);
  assert.equal((await res.json()).ok, true);
});
