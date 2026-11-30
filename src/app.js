// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { createStore, newId, findClient, requireClient, requireInvoice } from './store.js';
import { normaliseItems, computeTotals, invoiceState, dueDateFor, pendingLateFees, formatNumber, sequenceScope } from './invoice.js';
import { toMinor, formatMoney, currencyDecimals } from './money.js';
import { todayIn, assertDate, addDays, addMonths, isIsoDate } from './dates.js';
import { renderInvoicePdf, renderStatementPdf } from './pdf.js';
import { composeInvoiceEmail, composeStatementEmail, envelope, invoiceFacts, reminderTemplate } from './email.js';
import { createMailer, smtpConfigured } from './mailer.js';
import { planReminders, clientHistory } from './reminders.js';
import { agingReport, invoicesCsv } from './reports.js';
import { createAI, writeReminderCopy } from './ai-copy.js';
import { localeFor } from './i18n.js';

const wallClock = () => new Date().toISOString();

/** "10%" -> percent, "50" -> fixed amount in minor units, null/"" -> none */
export function parseDiscount(input, currency) {
  if (input === undefined || input === null || input === '' || input === 0) return null;
  if (typeof input === 'object') return input.type === 'fixed' && !Number.isInteger(input.value) ? { type: 'fixed', value: toMinor(input.value, currency) } : input;
  const s = String(input).trim();
  if (s.endsWith('%')) {
    const v = Number(s.slice(0, -1));
    if (!(v > 0 && v <= 100)) throw new Error(`Invalid discount "${input}"`);
    return { type: 'percent', value: v };
  }
  return { type: 'fixed', value: toMinor(s, currency) };
}

/**
 * @param {{ dir: string, env?: Record<string,string|undefined>, dryRun?: boolean, transport?: any, today?: string, aiProviders?: any, simulateOutage?: string[], log?: (m: string) => void, sleep?: (ms: number) => Promise<void> }} opts
 */
export function createApp({ dir, env = process.env, dryRun = false, transport, today: fixedToday, aiProviders, simulateOutage = [], log = () => {}, sleep } = /** @type {any} */ ({})) {
  const store = createStore(dir);
  let mailer;
  let ai;

  const business = () => store.business();
  /** Timestamps follow the app's "today" so --date simulations and catch-up runs stay consistent. */
  const nowIso = () => (fixedToday ? `${fixedToday}T${wallClock().slice(11)}` : wallClock());
  const today = () => fixedToday || todayIn(business().timezone || 'UTC');

  /** Emails go out only through SMTP, an explicit outbox, or a dry run. Never silently "sent" to nowhere. */
  function getMailer() {
    if (mailer) return mailer;
    if (!transport && !dryRun && env.EMAIL_TRANSPORT !== 'outbox' && !smtpConfigured(env)) {
      throw new Error('Email is not configured: set SMTP_HOST/SMTP_USER/SMTP_PASS in .env, or use --dry-run (preview into the outbox folder), or EMAIL_TRANSPORT=outbox.');
    }
    mailer = createMailer({ env, outboxDir: store.paths.outbox, dryRun, transport, ...(sleep ? { sleep } : {}) });
    return mailer;
  }

  function getAI() {
    if (ai === undefined) ai = createAI(env, { providers: aiProviders, simulate: simulateOutage, log }) || null;
    return ai;
  }

  const history = (inv, event, detail) => {
    inv.history ||= [];
    inv.history.push({ at: nowIso(), event, ...(detail ? { detail } : {}) });
    inv.updatedAt = nowIso();
  };

  // ---------------- clients ----------------

  function addClient(input) {
    const b = business();
    const email = String(input.email || '').trim();
    if (!input.name && !input.company) throw new Error('Client needs a name or company');
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error(`Invalid email "${email}"`);
    return store.update((db) => {
      if (email && db.clients.some((c) => c.email?.toLowerCase() === email.toLowerCase())) throw new Error(`A client with email ${email} already exists`);
      const client = {
        id: newId('cl'),
        name: String(input.name || input.company).trim(),
        company: input.company ? String(input.company).trim() : '',
        email,
        cc: [input.cc].flat().filter(Boolean).flatMap((s) => String(s).split(',')).map((s) => s.trim()).filter(Boolean),
        address: [input.address].flat().filter(Boolean).map(String),
        taxId: input.taxId || '',
        currency: String(input.currency || b.currency).toUpperCase(),
        language: input.language || b.language || 'en',
        paymentTermsDays: input.terms !== undefined ? Number(input.terms) : undefined,
        reminders: input.reminders !== false,
        notes: input.notes || '',
        createdAt: nowIso(),
      };
      currencyDecimals(client.currency);
      db.clients.push(client);
      return client;
    });
  }

  function updateClient(ref, patch) {
    return store.update((db) => {
      const c = requireClient(db, ref);
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) continue;
        if (k === 'cc') c.cc = [v].flat().flatMap((s) => String(s).split(',')).map((s) => s.trim()).filter(Boolean);
        else if (k === 'address') c.address = [v].flat().map(String);
        else if (k === 'currency') c.currency = String(v).toUpperCase();
        else if (k === 'terms') c.paymentTermsDays = Number(v);
        else c[k] = v;
      }
      return c;
    });
  }

  // ---------------- invoices ----------------

  function buildInvoice(db, input, b) {
    const client = requireClient(db, input.client || input.clientId);
    const currency = String(input.currency || client.currency || b.currency).toUpperCase();
    currencyDecimals(currency);
    const issueDate = assertDate(input.issueDate || today(), 'issue date');
    const terms = input.termsDays ?? client.paymentTermsDays ?? b.paymentTermsDays;
    const dueDate = input.dueDate ? assertDate(input.dueDate, 'due date') : dueDateFor(issueDate, terms);
    if (dueDate < issueDate) throw new Error('Due date is before the issue date');
    const items = normaliseItems(input.items, currency, input.taxRate ?? b.defaultTaxRate);
    let number = input.number;
    if (number) {
      if (db.invoices.some((i) => i.number.toLowerCase() === String(number).toLowerCase())) throw new Error(`Invoice number ${number} already exists`);
    } else {
      const pattern = b.invoiceNumberPattern;
      const scope = sequenceScope(pattern, issueDate);
      let seq = db.sequences[scope] || 0;
      do number = formatNumber(pattern, ++seq, issueDate);
      while (db.invoices.some((i) => i.number === number));
      db.sequences[scope] = seq;
    }
    /** @type {any} */
    const inv = {
      id: newId('in'),
      number,
      clientId: client.id,
      currency,
      issueDate,
      dueDate,
      status: 'draft',
      items,
      discount: parseDiscount(input.discount, currency),
      notes: input.notes || '',
      terms: input.terms || '',
      poNumber: input.poNumber || '',
      paymentUrl: input.paymentUrl || '',
      payments: [],
      fees: [],
      reminders: [],
      remindersPaused: false,
      ...(input.recurringId ? { recurringId: input.recurringId } : {}),
      createdAt: nowIso(),
      updatedAt: nowIso(),
      history: [],
    };
    if (computeTotals(inv).total <= 0) throw new Error('Invoice total must be greater than zero');
    history(inv, 'created');
    return inv;
  }

  function createInvoice(input) {
    const b = business();
    return store.update((db) => {
      const inv = buildInvoice(db, input, b);
      if (input.markSent) {
        inv.status = 'sent';
        inv.sentAt = `${inv.issueDate}T09:00:00.000Z`;
        history(inv, 'marked_sent', 'not emailed');
      }
      db.invoices.push(inv);
      return inv;
    });
  }

  function getInvoice(ref) {
    const db = store.load();
    const inv = requireInvoice(db, ref);
    const client = db.clients.find((c) => c.id === inv.clientId);
    return { invoice: inv, client, state: invoiceState(inv, today()) };
  }

  function listInvoices({ status = 'all', client } = {}) {
    const db = store.load();
    const d = today();
    const c = client ? requireClient(db, client) : null;
    return db.invoices
      .filter((i) => !c || i.clientId === c.id)
      .map((i) => ({ invoice: i, client: db.clients.find((x) => x.id === i.clientId), state: invoiceState(i, d) }))
      .filter(({ state }) => status === 'all' || state.status === status || (status === 'open' && ['sent', 'partial', 'overdue'].includes(state.status)))
      .sort((a, b) => b.invoice.issueDate.localeCompare(a.invoice.issueDate) || b.invoice.number.localeCompare(a.invoice.number));
  }

  async function pdfBuffer(inv, client) {
    return renderInvoicePdf({ invoice: inv, client, business: business(), baseDir: store.dir, today: today() });
  }

  async function writePdf(ref, out) {
    const { invoice, client } = getInvoice(ref);
    const buf = await pdfBuffer(invoice, client);
    const file = out ? path.resolve(out) : path.join(store.paths.pdf, `${invoice.number.replace(/[^\w.-]/g, '_')}.pdf`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, buf);
    return { file, bytes: buf.length, invoice };
  }

  function message({ b, client, invoice, mail, pdf, kind, threadId }) {
    return {
      ...envelope({ business: b, client, env }),
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
      attachments: pdf ? [{ filename: `${invoice.number}.pdf`, content: pdf, contentType: 'application/pdf' }] : [],
      headers: { 'X-Invtrack-Kind': kind, 'X-Invoice-Number': invoice.number },
      // Reminders thread under the original invoice email in the client's inbox.
      ...(threadId ? { inReplyTo: threadId, references: [threadId] } : {}),
    };
  }

  /** Email the invoice PDF to the client and mark it sent. */
  async function sendInvoice(ref, { resend = false } = {}) {
    const b = business();
    const { invoice, client } = getInvoice(ref);
    if (invoice.status === 'void') throw new Error(`${invoice.number} is void`);
    if (invoice.status === 'sent' && !resend) throw new Error(`${invoice.number} was already sent on ${invoice.sentAt?.slice(0, 10)} (use --resend)`);
    if (!client?.email) throw new Error(`Client ${client?.name} has no email address`);
    const pdf = await pdfBuffer(invoice, client);
    const mail = composeInvoiceEmail({ kind: 'invoice', invoice, client, business: b, today: today() });
    const res = await getMailer().send(message({ b, client, invoice, mail, pdf, kind: 'invoice' }));
    if (!dryRun) {
      store.update((db) => {
        const inv = requireInvoice(db, invoice.id);
        if (inv.status === 'draft') inv.status = 'sent';
        inv.sentAt ||= nowIso();
        inv.emailMessageId ||= res.messageId;
        history(inv, resend ? 'resent' : 'sent', `to ${client.email}`);
      });
    }
    return { ...res, invoice: invoice.number, to: client.email, dryRun };
  }

  /** Record a payment (idempotent per reference). Sends a thank-you / receipt email when enabled. */
  async function recordPayment(ref, { amount, amountMinor, date, method = '', reference = '', currency } = {}, { thank = true } = {}) {
    const b = business();
    const result = store.update((db) => {
      const inv = requireInvoice(db, ref);
      if (inv.status === 'void') throw new Error(`${inv.number} is void`);
      if (currency && String(currency).toUpperCase() !== inv.currency) throw new Error(`Currency mismatch: payment in ${String(currency).toUpperCase()}, invoice in ${inv.currency}`);
      if (reference && inv.payments.some((p) => p.reference === reference)) return { invoice: inv, duplicate: true };
      const before = invoiceState(inv, today());
      const minor = Number.isInteger(amountMinor) ? amountMinor : amount !== undefined && amount !== '' ? toMinor(amount, inv.currency) : before.balance;
      if (!(minor > 0)) throw new Error('Payment amount must be greater than zero (nothing is due?)');
      const payment = { id: newId('pm'), amount: minor, date: date ? assertDate(date, 'payment date') : today(), method, reference };
      inv.payments.push(payment);
      if (inv.status === 'draft') inv.status = 'sent';
      const after = invoiceState(inv, today());
      if (after.balance <= 0) inv.paidAt = `${payment.date}T12:00:00.000Z`;
      history(inv, 'payment', `${formatMoney(minor, inv.currency)}${method ? ` via ${method}` : ''}${reference ? ` (${reference})` : ''}`);
      const client = db.clients.find((c) => c.id === inv.clientId);
      return { invoice: inv, client, payment, fullyPaid: after.balance <= 0, balance: after.balance, overpaid: after.balance < 0 ? -after.balance : 0 };
    });
    if (result.duplicate) return result;
    if (thank && b.reminders?.thankYou && result.client?.email) {
      try {
        const mail = composeInvoiceEmail({ kind: 'thanks', invoice: result.invoice, client: result.client, business: b, today: today(), payment: result.payment });
        const res = await getMailer().send(message({ b, client: result.client, invoice: result.invoice, mail, kind: 'thanks', threadId: result.invoice.emailMessageId }));
        result.thanks = { sent: true, ...res };
      } catch (e) {
        result.thanks = { sent: false, error: /** @type {Error} */ (e).message };
      }
    }
    return result;
  }

  function setInvoiceFlag(ref, change) {
    return store.update((db) => {
      const inv = requireInvoice(db, ref);
      if (change === 'void') {
        if (inv.payments.length) throw new Error(`${inv.number} has payments; record a refund/credit note instead of voiding`);
        inv.status = 'void';
        inv.voidedAt = nowIso();
      } else if (change === 'pause') inv.remindersPaused = true;
      else if (change === 'resume') inv.remindersPaused = false;
      else if (change === 'mark-sent') {
        if (inv.status === 'draft') inv.status = 'sent';
        inv.sentAt ||= nowIso();
      }
      history(inv, change);
      return inv;
    });
  }

  // ---------------- reminders & daily run ----------------

  async function runReminders({ only, force = false } = {}) {
    const b = business();
    const d = today();
    const results = { sent: [], failed: [], skipped: [], feesAdded: [] };

    // 1. late fees (persisted unless dry run)
    const db0 = store.load();
    const feePlan = new Map();
    for (const inv of db0.invoices) {
      const fees = pendingLateFees(inv, d, b.lateFee);
      if (fees.length) feePlan.set(inv.id, fees);
    }
    if (feePlan.size && !dryRun) {
      store.update((db) => {
        for (const [id, fees] of feePlan) {
          const inv = db.invoices.find((i) => i.id === id);
          const have = new Set(inv.fees.map((f) => f.key));
          for (const f of fees) if (!have.has(f.key)) inv.fees.push(f), history(inv, 'late_fee', `${f.key} ${formatMoney(f.amount, inv.currency)}`);
        }
      });
    }
    const db = dryRun ? db0 : store.load();
    if (dryRun) for (const [id, fees] of feePlan) db.invoices.find((i) => i.id === id).fees.push(...fees);
    for (const [id, fees] of feePlan) {
      const inv = db.invoices.find((i) => i.id === id);
      results.feesAdded.push({ invoice: inv.number, amount: fees.reduce((a, f) => a + f.amount, 0), currency: inv.currency });
    }

    // 2. plan
    const onlyInv = only ? requireInvoice(db, only) : undefined;
    const plan = planReminders(db, b, d, { only: onlyInv, force });
    results.skipped = plan.skipped;
    if (!plan.due.length) return results;
    const m = getMailer();

    // 3. send one by one (SMTP providers dislike bursts); "sending" marker first = no double send after a crash
    for (const item of plan.due) {
      const { invoice, client, step } = item;
      const key = step.key;
      const at = nowIso();
      if (!dryRun) {
        const ok = store.update((dbw) => {
          const inv = requireInvoice(dbw, invoice.id);
          if (inv.reminders.some((r) => r.key === key && r.status !== 'failed')) return false;
          inv.reminders.push({ key, status: 'sending', at, tone: step.tone });
          return true;
        });
        if (!ok) continue;
      }
      const newFee = (feePlan.get(invoice.id) || []).reduce((a, f) => a + f.amount, 0);
      let override;
      let aiModel;
      if (b.reminders?.ai) {
        const router = getAI();
        if (router) {
          try {
            const facts = invoiceFacts({ invoice, client, business: b, today: d });
            const tpl = reminderTemplate(step, item.state.daysOverdue || -(item.state.daysUntilDue ?? 0));
            const tone = tpl === 'upcoming' || tpl === 'due' ? 'friendly' : step.tone;
            const copy = await writeReminderCopy(router, { facts, tone, client, business: b, history: clientHistory(db, client.id), feeText: newFee ? formatMoney(newFee, invoice.currency, facts.locale) : undefined });
            override = { subject: copy.subject, body: copy.body };
            aiModel = copy.model;
          } catch (e) {
            log(`[ai] all models failed for ${invoice.number}, using the template: ${/** @type {Error} */ (e).message}`);
          }
        }
      }
      try {
        const mail = composeInvoiceEmail({ kind: 'reminder', invoice, client, business: b, today: d, step, newFee, override });
        const pdf = b.reminders?.attachPdf ? await pdfBuffer(invoice, client) : undefined;
        const res = await m.send(message({ b, client, invoice, mail, pdf, kind: `reminder-${key}`, threadId: invoice.emailMessageId }));
        if (!dryRun) {
          store.update((dbw) => {
            const inv = requireInvoice(dbw, invoice.id);
            const r = inv.reminders.find((x) => x.key === key && x.status === 'sending');
            Object.assign(r, { status: 'sent', messageId: res.messageId, ...(aiModel ? { ai: aiModel } : {}) });
            history(inv, 'reminder', `${key} (${step.tone}) to ${client.email}`);
          });
        }
        results.sent.push({ invoice: invoice.number, client: client.company || client.name, to: client.email, step: key, tone: step.tone, balance: formatMoney(item.state.balance, invoice.currency), daysOverdue: item.state.daysOverdue, subject: mail.subject, ai: aiModel || null, file: res.file });
      } catch (e) {
        const error = /** @type {Error} */ (e).message;
        if (!dryRun) {
          store.update((dbw) => {
            const inv = requireInvoice(dbw, invoice.id);
            const r = inv.reminders.find((x) => x.key === key && x.status === 'sending');
            Object.assign(r, { status: 'failed', error });
          });
        }
        results.failed.push({ invoice: invoice.number, step: key, error });
      }
    }
    return results;
  }

  // ---------------- recurring (retainers) ----------------

  const INTERVALS = { weekly: [7, 0], monthly: [0, 1], quarterly: [0, 3], yearly: [0, 12] };

  function addRecurring(input) {
    const b = business();
    if (!INTERVALS[input.interval || 'monthly']) throw new Error(`Interval must be one of ${Object.keys(INTERVALS).join(', ')}`);
    return store.update((db) => {
      const client = requireClient(db, input.client);
      const currency = String(input.currency || client.currency || b.currency).toUpperCase();
      const rec = {
        id: newId('rc'),
        clientId: client.id,
        currency,
        items: normaliseItems(input.items, currency, input.taxRate ?? b.defaultTaxRate),
        discount: parseDiscount(input.discount, currency),
        interval: input.interval || 'monthly',
        nextDate: assertDate(input.start || today(), 'start date'),
        endDate: input.end ? assertDate(input.end, 'end date') : '',
        termsDays: input.termsDays,
        notes: input.notes || '',
        autoSend: Boolean(input.autoSend),
        active: true,
        createdAt: nowIso(),
      };
      db.recurring.push(rec);
      return rec;
    });
  }

  function stopRecurring(id) {
    return store.update((db) => {
      const r = db.recurring.find((x) => x.id === id);
      if (!r) throw new Error(`Recurring plan ${id} not found`);
      r.active = false;
      return r;
    });
  }

  /** Create invoices for every recurring plan whose date has come (catches up missed periods, max 12). */
  async function processRecurring() {
    const b = business();
    const d = today();
    const created = [];
    if (dryRun) {
      const db = store.load();
      for (const r of db.recurring.filter((x) => x.active && x.nextDate <= d)) created.push({ invoice: '(preview)', recurring: r.id, issueDate: r.nextDate, autoSend: r.autoSend });
      return created;
    }
    const toSend = store.update((db) => {
      const send = [];
      for (const r of db.recurring) {
        let guard = 0;
        while (r.active && r.nextDate <= d && guard++ < 12) {
          if (r.endDate && r.nextDate > r.endDate) {
            r.active = false;
            break;
          }
          const inv = buildInvoice(db, { clientId: r.clientId, items: r.items.map((it) => ({ ...it, unitPriceMinor: it.unitPrice })), currency: r.currency, issueDate: r.nextDate, termsDays: r.termsDays, discount: r.discount, notes: r.notes, recurringId: r.id }, b);
          db.invoices.push(inv);
          created.push({ invoice: inv.number, recurring: r.id, issueDate: inv.issueDate, autoSend: r.autoSend });
          if (r.autoSend) send.push({ id: inv.id, number: inv.number });
          const [days, months] = INTERVALS[r.interval];
          // Always count from the anchor so Jan 31 -> Feb 28 -> Mar 31 (no drift to the 28th).
          r.anchor ||= r.nextDate;
          r.count = (r.count || 0) + 1;
          r.nextDate = days ? addDays(r.anchor, days * r.count) : addMonths(r.anchor, months * r.count);
          r.lastInvoice = inv.number;
        }
      }
      return send;
    });
    for (const { id, number } of toSend) {
      const c = created.find((x) => x.invoice === number);
      try {
        await sendInvoice(id);
        c.sent = true;
      } catch (e) {
        c.sent = false;
        c.error = /** @type {Error} */ (e).message;
        log(`[recurring] could not email ${number}: ${c.error}`);
      }
    }
    return created;
  }

  /** The daily job: recurring invoices, late fees, reminders. Safe to run many times a day. */
  async function runDaily(opts = {}) {
    const recurring = await processRecurring();
    const reminders = await runReminders(opts);
    if (!dryRun) store.update((db) => void (db.meta.lastRun = { date: today(), at: nowIso(), sent: reminders.sent.length, failed: reminders.failed.length }));
    return { date: today(), dryRun, recurring, ...reminders };
  }

  // ---------------- statements, reports, import ----------------

  async function statement(clientRef, { send = false, out } = {}) {
    const b = business();
    const db = store.load();
    const client = requireClient(db, clientRef);
    const d = today();
    const invoices = db.invoices.filter((i) => i.clientId === client.id && ['sent', 'partial', 'overdue'].includes(invoiceState(i, d).status)).sort((a, z) => a.dueDate.localeCompare(z.dueDate));
    const pdf = await renderStatementPdf({ client, invoices, business: b, baseDir: store.dir, today: d });
    const file = out ? path.resolve(out) : path.join(store.paths.pdf, `statement-${(client.company || client.name).replace(/[^\w-]+/g, '_')}-${d}.pdf`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, pdf);
    const totals = new Map();
    for (const i of invoices) totals.set(i.currency, (totals.get(i.currency) || 0) + invoiceState(i, d).balance);
    const locale = localeFor(client.language || b.language, b.locale);
    const totalText = [...totals].map(([c, v]) => formatMoney(v, c, locale)).join(' + ') || formatMoney(0, client.currency || b.currency, locale);
    let email;
    if (send) {
      if (!client.email) throw new Error('Client has no email');
      const mail = composeStatementEmail({ client, business: b, totalText });
      email = await getMailer().send({ ...envelope({ business: b, client, env }), ...mail, attachments: [{ filename: `statement-${d}.pdf`, content: pdf }], headers: { 'X-Invtrack-Kind': 'statement', 'X-Invoice-Number': client.id } });
    }
    return { file, invoices: invoices.length, total: totalText, email };
  }

  const report = () => agingReport(store.load(), today());
  const csv = () => invoicesCsv(store.load(), today());

  /**
   * Import open invoices from another tool. CSV columns (header names, any order):
   * number, client_name | client, client_email | email, issue_date, due_date, amount | total, currency, paid, description
   */
  function importCsv(text) {
    const rows = parseCsv(text);
    if (rows.length < 2) throw new Error('CSV has no data rows');
    const head = rows[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
    const col = (row, ...names) => {
      for (const n of names) {
        const i = head.indexOf(n);
        if (i >= 0 && row[i] !== undefined && row[i].trim() !== '') return row[i].trim();
      }
      return '';
    };
    const b = business();
    const out = { created: [], skipped: [] };
    for (const row of rows.slice(1)) {
      if (row.every((c) => !c.trim())) continue;
      const number = col(row, 'number', 'invoice', 'invoice_number');
      try {
        const email = col(row, 'client_email', 'email');
        const name = col(row, 'client_name', 'client', 'company', 'customer') || email;
        const currency = (col(row, 'currency') || b.currency).toUpperCase();
        const db = store.load();
        let client = findClient(db, email) || findClient(db, name);
        if (!client) client = addClient({ name, email, currency });
        const issueDate = col(row, 'issue_date', 'date', 'invoice_date');
        const dueDate = col(row, 'due_date', 'due');
        if (!isIsoDate(issueDate)) throw new Error(`bad issue_date "${issueDate}"`);
        const amount = parseLooseAmount(col(row, 'amount', 'total'));
        const inv = createInvoice({
          client: client.id,
          number: number || undefined,
          currency,
          issueDate,
          dueDate: dueDate || undefined,
          items: [{ description: col(row, 'description') || `Invoice ${number || ''}`.trim(), quantity: 1, unitPrice: amount, taxRate: 0 }],
          markSent: true,
        });
        const paid = col(row, 'paid', 'amount_paid');
        if (paid && Number(parseLooseAmount(paid)) > 0) {
          store.update((dbw) => {
            const i = requireInvoice(dbw, inv.id);
            i.payments.push({ id: newId('pm'), amount: toMinor(parseLooseAmount(paid), currency), date: issueDate, method: 'imported', reference: `import-${inv.number}` });
            if (invoiceState(i, today()).balance <= 0) i.paidAt = `${issueDate}T12:00:00.000Z`;
          });
        }
        out.created.push(inv.number);
      } catch (e) {
        out.skipped.push({ number, error: /** @type {Error} */ (e).message });
      }
    }
    return out;
  }

  return {
    store,
    env,
    dryRun,
    business,
    today,
    getMailer,
    getAI,
    addClient,
    updateClient,
    createInvoice,
    getInvoice,
    listInvoices,
    writePdf,
    pdfBuffer,
    sendInvoice,
    recordPayment,
    setInvoiceFlag,
    runReminders,
    runDaily,
    addRecurring,
    stopRecurring,
    processRecurring,
    statement,
    report,
    csv,
    importCsv,
  };
}

/** "1.234,50" (EU) / "1,234.50" / "$1,234.50" -> "1234.50" */
export function parseLooseAmount(v) {
  let s = String(v ?? '').replace(/[^\d.,-]/g, '');
  if (/,\d{1,2}$/.test(s) && (s.match(/,/g) || []).length === 1) s = s.replace(/\./g, '').replace(',', '.');
  else s = s.replace(/,/g, '');
  return s;
}

/** Small RFC 4180 CSV parser (quotes, escaped quotes, CRLF, BOM). Delimiter , or ; detected from the header. */
export function parseCsv(text) {
  const s = String(text).replace(/^\uFEFF/, '');
  const first = s.split(/\r?\n/, 1)[0];
  const delim = (first.match(/;/g) || []).length > (first.match(/,/g) || []).length ? ';' : ',';
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"' && s[i + 1] === '"') (cell += '"'), i++;
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) row.push(cell), (cell = '');
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) row.push(cell), rows.push(row);
  return rows;
}
