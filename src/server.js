// @ts-check
import crypto from 'node:crypto';
import express from 'express';
import { clockIn } from './dates.js';
import { computeTotals } from './invoice.js';
import { formatMoney } from './money.js';

// ---------------- signatures ----------------

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/**
 * Generic payment webhook signature (Zapier / Make / n8n / your own code):
 *   X-Invtrack-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
 */
export function signGeneric(body, secret, t = Math.floor(Date.now() / 1000)) {
  const v1 = crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  return `t=${t},v1=${v1}`;
}

function parseSigHeader(h) {
  const out = { t: '', v1: /** @type {string[]} */ ([]) };
  for (const part of String(h || '').split(',')) {
    const [k, v] = part.split('=').map((s) => s?.trim());
    if (k === 't') out.t = v;
    if (k === 'v1' && v) out.v1.push(v);
  }
  return out;
}

/** Works for both our header and Stripe-Signature (same scheme). Several secrets = rotation. */
export function verifySignature(raw, header, secrets, toleranceSec = 300, now = Date.now()) {
  const { t, v1 } = parseSigHeader(header);
  if (!t || !v1.length) return { ok: false, reason: 'missing signature' };
  if (Math.abs(now / 1000 - Number(t)) > toleranceSec) return { ok: false, reason: 'timestamp outside tolerance' };
  for (const secret of secrets.filter(Boolean)) {
    const expected = crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
    if (v1.some((sig) => safeEqual(sig, expected))) return { ok: true };
  }
  return { ok: false, reason: 'signature mismatch' };
}

const secretsFrom = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);

// ---------------- app ----------------

export function createServer(app, { env = process.env, log = console.log } = {}) {
  const server = express();
  server.disable('x-powered-by');
  const startedAt = new Date().toISOString();

  const isLoopback = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress || '');
  function auth(req, res, next) {
    const token = env.API_TOKEN;
    if (!token) {
      if (isLoopback(req)) return next();
      return res.status(401).json({ error: 'Set API_TOKEN to use the API from other machines' });
    }
    const got = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    if (!safeEqual(got, token)) return res.status(401).json({ error: 'Invalid or missing bearer token' });
    next();
  }

  const view = ({ invoice, client, state }) => ({
    id: invoice.id,
    number: invoice.number,
    client: client ? { id: client.id, name: client.name, company: client.company, email: client.email } : null,
    currency: invoice.currency,
    issueDate: invoice.issueDate,
    dueDate: invoice.dueDate,
    status: state.status,
    daysOverdue: state.daysOverdue,
    total: state.total + state.fees,
    paid: state.paid,
    balance: state.balance,
    balanceFormatted: formatMoney(state.balance, invoice.currency),
    remindersSent: (invoice.reminders || []).filter((r) => r.status === 'sent').map((r) => ({ step: r.key, at: r.at })),
    remindersPaused: Boolean(invoice.remindersPaused),
  });

  const wrap = (fn) => async (req, res) => {
    try {
      await fn(req, res);
    } catch (e) {
      const msg = /** @type {Error} */ (e).message;
      res.status(/not found/i.test(msg) ? 404 : 400).json({ error: msg });
    }
  };

  server.get('/health', (_req, res) => {
    let workspace = 'ok';
    try {
      app.business();
    } catch {
      workspace = 'missing';
    }
    res.json({ ok: workspace === 'ok', workspace, startedAt, today: workspace === 'ok' ? app.today() : null, lastRun: workspace === 'ok' ? app.store.load().meta.lastRun || null : null, ai: app.getAI()?.status?.() || 'off' });
  });

  // ---- webhooks: raw body first, verify, then parse ----
  const raw = express.raw({ type: '*/*', limit: '1mb' });

  server.post('/webhooks/payment', raw, async (req, res) => {
    const body = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
    const secrets = secretsFrom(env.PAYMENT_WEBHOOK_SECRET);
    if (!secrets.length) return res.status(503).json({ error: 'PAYMENT_WEBHOOK_SECRET not set' });
    const v = verifySignature(body, req.get('x-invtrack-signature'), secrets);
    if (!v.ok) return res.status(401).json({ error: v.reason });
    let p;
    try {
      p = JSON.parse(body);
    } catch {
      return res.status(400).json({ error: 'invalid JSON' });
    }
    const ref = p.invoice || p.invoice_number || p.number;
    if (!ref) return res.status(400).json({ error: 'invoice is required' });
    const eventId = `generic:${p.id || p.reference || crypto.createHash('sha256').update(body).digest('hex').slice(0, 24)}`;
    await handlePayment(res, { eventId, ref, amount: p.amount, amountMinor: p.amountMinor ?? p.amount_minor, currency: p.currency, date: p.paidAt?.slice?.(0, 10) || p.date, method: p.method || 'webhook', reference: p.reference || p.id || eventId });
  });

  server.post('/webhooks/stripe', raw, async (req, res) => {
    const body = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
    const secrets = secretsFrom(env.STRIPE_WEBHOOK_SECRET);
    if (!secrets.length) return res.status(503).json({ error: 'STRIPE_WEBHOOK_SECRET not set' });
    const v = verifySignature(body, req.get('stripe-signature'), secrets);
    if (!v.ok) return res.status(400).json({ error: v.reason });
    const event = JSON.parse(body);
    const o = event.data?.object || {};
    let ref;
    let amountMinor;
    if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
      if (o.payment_status !== 'paid') return res.json({ received: true, skipped: 'not_paid_yet' });
      ref = o.metadata?.invoice_number || o.client_reference_id;
      amountMinor = o.amount_total;
    } else if (event.type === 'payment_intent.succeeded') {
      ref = o.metadata?.invoice_number;
      amountMinor = o.amount_received;
    } else return res.json({ received: true, skipped: 'ignored_event' });
    if (!ref) return res.json({ received: true, skipped: 'no_invoice_reference' });
    const paidAt = o.created ? new Date(o.created * 1000).toISOString().slice(0, 10) : undefined;
    await handlePayment(res, { eventId: `stripe:${event.id}`, ref, amountMinor, currency: o.currency, date: paidAt, method: 'stripe', reference: o.payment_intent || o.id });
  });

  /** Unknown invoice -> 200 + skipped (retrying won't help); unexpected error -> 500 so the sender retries. */
  async function handlePayment(res, { eventId, ref, amount, amountMinor, currency, date, method, reference }) {
    const db = app.store.load();
    if (db.events[eventId]) return res.json({ received: true, duplicate: true });
    try {
      app.getInvoice(ref);
    } catch {
      log(`[webhook] ${eventId}: invoice ${ref} not found`);
      return res.json({ received: true, skipped: 'invoice_not_found' });
    }
    try {
      const r = await app.recordPayment(ref, { amount, amountMinor: amountMinor !== undefined ? Number(amountMinor) : undefined, currency, date, method, reference });
      app.store.update((dbw) => {
        dbw.events[eventId] = new Date().toISOString();
        // keep the dedupe table small
        const keys = Object.keys(dbw.events);
        if (keys.length > 2000) for (const k of keys.slice(0, keys.length - 2000)) delete dbw.events[k];
      });
      log(`[webhook] ${eventId}: ${r.duplicate ? 'duplicate payment' : `payment recorded on ${r.invoice.number}${r.fullyPaid ? ' (paid in full, reminders stop)' : ''}`}`);
      res.json({ received: true, invoice: r.invoice.number, duplicate: Boolean(r.duplicate), fullyPaid: Boolean(r.fullyPaid), balance: r.balance });
    } catch (e) {
      const msg = /** @type {Error} */ (e).message;
      if (/mismatch|void|greater than zero/i.test(msg)) return res.json({ received: true, skipped: msg });
      res.status(500).json({ error: msg });
    }
  }

  // ---- JSON API ----
  const api = express.Router();
  api.use(auth, express.json({ limit: '256kb' }));
  api.get('/invoices', wrap(async (req, res) => res.json(app.listInvoices({ status: String(req.query.status || 'all'), client: req.query.client ? String(req.query.client) : undefined }).map(view))));
  api.get('/invoices/:ref', wrap(async (req, res) => {
    const r = app.getInvoice(req.params.ref);
    res.json({ ...view(r), items: r.invoice.items, totals: computeTotals(r.invoice), payments: r.invoice.payments, history: r.invoice.history });
  }));
  api.get('/invoices/:ref/pdf', wrap(async (req, res) => {
    const { invoice, client } = app.getInvoice(req.params.ref);
    const buf = await app.pdfBuffer(invoice, client);
    res.type('application/pdf').set('Content-Disposition', `inline; filename="${invoice.number}.pdf"`).send(buf);
  }));
  api.post('/invoices', wrap(async (req, res) => {
    const inv = app.createInvoice(req.body || {});
    let sent = null;
    if (req.body?.send) sent = await app.sendInvoice(inv.id);
    res.status(201).json({ ...view(app.getInvoice(inv.id)), sent });
  }));
  api.post('/invoices/:ref/send', wrap(async (req, res) => res.json(await app.sendInvoice(req.params.ref, { resend: Boolean(req.body?.resend) }))));
  api.post('/invoices/:ref/payments', wrap(async (req, res) => {
    const r = await app.recordPayment(req.params.ref, req.body || {});
    res.status(r.duplicate ? 200 : 201).json({ invoice: r.invoice.number, duplicate: Boolean(r.duplicate), fullyPaid: Boolean(r.fullyPaid), balance: r.balance, thanks: r.thanks || null });
  }));
  for (const action of ['pause', 'resume', 'void']) {
    api.post(`/invoices/:ref/${action}`, wrap(async (req, res) => res.json(view(app.getInvoice(app.setInvoiceFlag(req.params.ref, action).id)))));
  }
  api.get('/clients', wrap(async (_req, res) => res.json(app.store.load().clients)));
  api.post('/clients', wrap(async (req, res) => res.status(201).json(app.addClient(req.body || {}))));
  api.get('/reports/aging', wrap(async (_req, res) => res.json(app.report())));
  api.get('/reports/invoices.csv', wrap(async (_req, res) => res.type('text/csv').send(app.csv())));
  api.post('/run', wrap(async (_req, res) => res.json(await app.runDaily())));
  server.use('/api', api);

  server.use((_req, res) => res.status(404).json({ error: 'not found' }));
  return server;
}

/**
 * In-process daily scheduler: once per calendar day (business timezone) at RUN_HOUR or later.
 * The last run date lives in db.json, so a restart never runs the job twice on the same day.
 */
export function startScheduler(app, { hour = 9, intervalMs = 60_000, log = console.log } = {}) {
  let running = false;
  let lastFail = 0;
  const tick = async () => {
    if (running || Date.now() - lastFail < 15 * 60_000) return;
    try {
      const tz = app.business().timezone || 'UTC';
      const today = app.today();
      if (clockIn(tz).hour < hour || app.store.load().meta.lastRun?.date === today) return;
      running = true;
      const r = await app.runDaily();
      log(`[scheduler] ${today}: ${r.sent.length} reminder(s) sent, ${r.failed.length} failed, ${r.recurring.length} recurring invoice(s)`);
    } catch (e) {
      lastFail = Date.now();
      log(`[scheduler] run failed (retry in 15 min): ${/** @type {Error} */ (e).message}`);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  setTimeout(tick, 2000).unref?.();
  return () => clearInterval(timer);
}
