import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setup, on, fakeTransport } from './helpers.js';
import { renderInvoicePdf } from '../src/pdf.js';
import { DEFAULT_BUSINESS } from '../src/store.js';

const items = [{ description: 'Website redesign', quantity: 1, unitPrice: 2500 }, { description: 'Hosting', quantity: 12, unitPrice: 15 }];

test('create -> send -> reminders over time -> payment stops them', async () => {
  const { dir, app, client, transport } = setup({ today: '2026-03-01' });
  const inv = app.createInvoice({ client: client.email, items, taxRate: 10 });
  assert.equal(inv.number, 'INV-2026-0001');
  assert.equal(inv.dueDate, '2026-03-15');
  assert.equal(inv.status, 'draft');

  const s = await app.sendInvoice(inv.number);
  assert.equal(s.to, 'ada@client.test');
  const first = transport.sent[0];
  assert.match(first.subject, /Invoice INV-2026-0001 from Test Studio \(\$2,948\.00\)/);
  assert.equal(first.attachments[0].filename, 'INV-2026-0001.pdf');
  assert.equal(first.attachments[0].content.subarray(0, 5).toString(), '%PDF-');
  await assert.rejects(app.sendInvoice(inv.number), /already sent/);

  // 3 days before due
  let day = on(dir, '2026-03-12');
  let r = await day.app.runDaily();
  assert.deepEqual(r.sent.map((x) => x.step), ['pre-3']);
  const rem = day.transport.sent[0];
  assert.match(rem.subject, /Friendly reminder/);
  assert.equal(rem.inReplyTo, '<m1@test>'); // threads under the invoice email
  assert.equal(rem.attachments.length, 1);
  // same day again: nothing
  r = await on(dir, '2026-03-12').app.runDaily();
  assert.equal(r.sent.length, 0);

  // 8 days late: one email only (late-7), firm tone
  day = on(dir, '2026-03-23');
  r = await day.app.runDaily();
  assert.deepEqual(r.sent.map((x) => x.step), ['late-7']);
  assert.match(day.transport.sent[0].subject, /Payment overdue/);

  // partial payment, then full payment by reference (idempotent) + receipt
  day = on(dir, '2026-03-24');
  const p1 = await day.app.recordPayment(inv.number, { amount: 948, reference: 'tx-1', method: 'bank' });
  assert.equal(p1.fullyPaid, false);
  assert.equal(p1.balance, 200000);
  assert.match(day.transport.sent[0].subject, /Payment received/);
  assert.match(day.transport.sent[0].text, /remaining balance is \$2,000\.00/);
  const dup = await day.app.recordPayment(inv.number, { amount: 948, reference: 'tx-1' });
  assert.equal(dup.duplicate, true);
  const p2 = await day.app.recordPayment(inv.number, { reference: 'tx-2' });
  assert.equal(p2.fullyPaid, true);
  assert.equal(day.app.getInvoice(inv.number).state.status, 'paid');

  r = await on(dir, '2026-04-30').app.runDaily();
  assert.equal(r.sent.length, 0);
  const hist = on(dir, '2026-04-30').app.getInvoice(inv.number).invoice.history.map((h) => h.event);
  assert.deepEqual(hist, ['created', 'sent', 'reminder', 'reminder', 'payment', 'payment']);
});

test('dry run writes .eml previews and changes nothing', async () => {
  const { dir, app, client } = setup({ today: '2026-03-01' });
  const inv = app.createInvoice({ client: client.id, items, markSent: true });
  const before = fs.readFileSync(path.join(dir, 'db.json'), 'utf8');
  const { app: dry } = on(dir, '2026-03-20', { dryRun: true, transport: null });
  const r = await dry.runDaily();
  assert.equal(r.sent.length, 1);
  assert.ok(r.sent[0].file.endsWith('.eml'));
  assert.ok(fs.readFileSync(r.sent[0].file, 'utf8').includes(inv.number));
  assert.equal(fs.readFileSync(path.join(dir, 'db.json'), 'utf8'), before);
});

test('no SMTP and no dry run -> clear error, nothing marked as sent', async () => {
  const { dir, app, client } = setup({ today: '2026-03-01' });
  app.createInvoice({ client: client.id, items, markSent: true });
  const { app: noMail } = on(dir, '2026-03-20', { transport: null });
  await assert.rejects(noMail.runDaily(), /Email is not configured/);
  const inv = noMail.listInvoices()[0].invoice;
  assert.deepEqual(inv.reminders, []);
});

test('transient SMTP failure is retried, permanent failure is logged and retried next run', async () => {
  const { dir, app, client } = setup({ today: '2026-03-01' });
  app.createInvoice({ client: client.id, items, markSent: true });
  const flaky = fakeTransport({ fail: (n) => (n === 1 ? Object.assign(new Error('421 try later'), { responseCode: 421 }) : null) });
  let r = await on(dir, '2026-03-18', { transport: flaky }).app.runDaily();
  assert.equal(r.sent.length, 1);
  const bad = fakeTransport({ fail: () => Object.assign(new Error('550 mailbox unknown'), { responseCode: 550 }) });
  r = await on(dir, '2026-03-22', { transport: bad }).app.runDaily();
  assert.equal(r.failed.length, 1);
  assert.equal(bad.sent.length, 0);
  r = await on(dir, '2026-03-23').app.runDaily();
  assert.deepEqual(r.sent.map((x) => x.step), ['late-7']);
});

test('late fees are applied once per period and mentioned in the reminder', async () => {
  const { dir, app, client } = setup({ today: '2026-03-01', business: { lateFee: { enabled: true, autoApply: true, type: 'fixed', value: 25, graceDays: 7, recurring: 'monthly' } } });
  const inv = app.createInvoice({ client: client.id, items: [{ description: 'x', quantity: 1, unitPrice: 1000 }], markSent: true });
  const day = on(dir, '2026-03-23');
  const r = await day.app.runDaily();
  assert.deepEqual(r.feesAdded.map((f) => f.amount), [2500]);
  assert.match(day.transport.sent[0].text, /late fee of \$25\.00 has been added/);
  assert.match(day.transport.sent[0].subject, /\$1,025\.00/);
  const again = await on(dir, '2026-03-24').app.runDaily();
  assert.equal(again.feesAdded.length, 0);
  assert.equal(on(dir, '2026-03-24').app.getInvoice(inv.id).state.balance, 102500);
});

test('client language: German invoice email and PDF labels', async () => {
  const { app } = setup({ today: '2026-03-01' });
  const de = app.addClient({ name: 'Jonas Becker', company: 'Kestrel GmbH', email: 'j@k.test', currency: 'EUR', language: 'de' });
  const inv = app.createInvoice({ client: de.id, items: [{ description: 'Entwicklung', quantity: 10, unitPrice: 95.5 }], taxRate: 19 });
  const t = fakeTransport();
  const { app: a2 } = on(app.store.dir, '2026-03-01', { transport: t });
  await a2.sendInvoice(inv.id);
  assert.match(t.sent[0].subject, /^Rechnung INV-2026-0001 von Test Studio \(1\.136,45/);
  assert.match(t.sent[0].text, /^Hallo Jonas,/);
});

test('recurring retainer: catches up missed months, auto-sends, stops at end date', async () => {
  const { dir, app, client } = setup({ today: '2026-01-31' });
  app.addRecurring({ client: client.id, items: [{ description: 'Retainer', quantity: 1, unitPrice: 800 }], interval: 'monthly', start: '2026-01-31', end: '2026-04-30', autoSend: true });
  const day = on(dir, '2026-03-31');
  const r = await day.app.runDaily();
  assert.deepEqual(r.recurring.map((x) => x.issueDate), ['2026-01-31', '2026-02-28', '2026-03-31']);
  assert.ok(r.recurring.every((x) => x.sent));
  assert.equal(day.transport.sent.filter((m) => m.headers['X-Invtrack-Kind'] === 'invoice').length, 3);
  const r2 = await on(dir, '2026-03-31').app.runDaily();
  assert.equal(r2.recurring.length, 0);
  const r3 = await on(dir, '2026-07-01').app.processRecurring();
  assert.deepEqual(r3.map((x) => x.issueDate), ['2026-04-30']);
});

test('CSV import of open invoices from another tool', async () => {
  const { app } = setup({ today: '2026-03-01' });
  const csv = 'number;client_name;client_email;issue_date;due_date;amount;currency;paid\nOLD-1;Beta Corp;ap@beta.test;2026-01-10;2026-02-10;1.250,00;EUR;250\nOLD-2;Beta Corp;ap@beta.test;bad-date;;100;EUR;\n';
  const r = app.importCsv(csv);
  assert.deepEqual(r.created, ['OLD-1']);
  assert.equal(r.skipped.length, 1);
  const { state } = app.getInvoice('OLD-1');
  assert.equal(state.total, 125000);
  assert.equal(state.balance, 100000);
  assert.equal(state.status, 'overdue');
});

test('void, pause and statement', async () => {
  const { app, client } = setup({ today: '2026-03-01' });
  const a = app.createInvoice({ client: client.id, items, markSent: true });
  const b = app.createInvoice({ client: client.id, items, markSent: true, issueDate: '2026-02-01' });
  app.setInvoiceFlag(a.id, 'pause');
  app.setInvoiceFlag(b.id, 'void');
  const { app: later } = on(app.store.dir, '2026-04-01');
  const r = await later.runReminders();
  assert.equal(r.sent.length, 0);
  assert.deepEqual(r.skipped.map((s) => s.reason), ['paused']);
  await later.recordPayment(a.id, { amount: 100 }, { thank: false });
  assert.throws(() => later.setInvoiceFlag(a.id, 'void'), /has payments/);
  const st = await later.statement(client.id);
  assert.equal(st.invoices, 1);
  assert.ok(fs.readFileSync(st.file).subarray(0, 5).toString() === '%PDF-');
});

test('PDF: long invoices paginate, non-Latin text does not crash', async () => {
  const many = Array.from({ length: 60 }, (_, i) => ({ description: `Task ${i + 1}: ${'detailed work description '.repeat(i % 4)}`, quantity: 1, unitPrice: 100 + i, taxRate: 0 }));
  const inv = { number: 'INV-9', currency: 'USD', issueDate: '2026-03-01', dueDate: '2026-03-15', status: 'sent', items: many, payments: [], fees: [], notes: 'Merci — ünïcødé ✓ 日本' };
  const buf = await renderInvoicePdf({ invoice: inv, client: { name: 'Ada', email: 'a@b.c' }, business: { ...DEFAULT_BUSINESS, paymentLink: 'https://pay.test/{number}?a={amount}' }, today: '2026-03-02' });
  const pdf = buf.toString('latin1');
  assert.equal(pdf.slice(0, 5), '%PDF-');
  const pages = (pdf.match(/\/Type \/Page\b/g) || []).length;
  assert.ok(pages >= 2, `expected >= 2 pages, got ${pages}`);
  assert.ok(pdf.includes('https://pay.test/INV-9?a=') || buf.length > 5000);
});

test('AI reminder copy: good output used, bad output falls back to the template', async () => {
  const good = { configured: true, async complete() { return { text: JSON.stringify({ subject: 'Quick nudge on INV-2026-0001', body: 'Hi Ada,\n\nHope the launch went well! Invoice INV-2026-0001 for $2,680.00 is now a few days past due. Could you check on it?' }) }; } };
  const bad = { configured: true, async complete() { return { text: JSON.stringify({ subject: 'INV-2026-0001', body: 'Please pay $9,999.00' }) }; } };
  const env = { GEMINI_API_KEY: 'x', AI_CHAIN: 'gemini:test-model', AI_HEDGE_MS: '0' };
  for (const [provider, expectAI] of [[good, true], [bad, false]]) {
    const { dir, app, client } = setup({ today: '2026-03-01', business: { reminders: { ai: true } } });
    app.createInvoice({ client: client.id, items, markSent: true });
    const day = on(dir, '2026-03-18', { env, aiProviders: { gemini: provider } });
    const r = await day.app.runDaily();
    assert.equal(r.sent.length, 1);
    const msg = day.transport.sent[0];
    if (expectAI) {
      assert.equal(msg.subject, 'Quick nudge on INV-2026-0001');
      assert.match(msg.text, /Hope the launch went well/);
      assert.equal(r.sent[0].ai, 'gemini:test-model');
      assert.match(msg.text, /https?:|Already paid/); // system footer still added
    } else {
      assert.match(msg.subject, /3 days overdue/);
      assert.equal(r.sent[0].ai, null);
      assert.doesNotMatch(msg.text, /9,999/);
    }
  }
});
