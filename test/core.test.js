import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toMinor, fromMinor, formatMoney, allocate, currencyDecimals } from '../src/money.js';
import { addDays, addMonths, diffDays, todayIn, isIsoDate } from '../src/dates.js';
import { computeTotals, invoiceState, parseItemSpec, normaliseItems, pendingLateFees, formatNumber, sequenceScope } from '../src/invoice.js';
import { parseCsv, parseLooseAmount, parseDiscount } from '../src/app.js';
import { guardCopy } from '../src/ai-copy.js';
import { bucketFor } from '../src/reports.js';

test('money: minor units per currency, no float drift', () => {
  assert.equal(toMinor('19.99', 'USD'), 1999);
  assert.equal(toMinor(0.1 + 0.2, 'USD'), 30);
  assert.equal(toMinor('1,234.5', 'EUR'), 123450);
  assert.equal(toMinor(1500, 'JPY'), 1500);
  assert.equal(currencyDecimals('KWD'), 3);
  assert.equal(toMinor('1.005', 'USD'), 101);
  assert.equal(fromMinor(123450, 'EUR'), 1234.5);
  assert.equal(formatMoney(123450, 'USD', 'en-US'), '$1,234.50');
  assert.throws(() => toMinor('abc', 'USD'));
  assert.throws(() => currencyDecimals('XXXX'));
});

test('money: allocate keeps every cent', () => {
  const parts = allocate(1000, [1, 1, 1]);
  assert.equal(parts.reduce((a, b) => a + b, 0), 1000);
  assert.deepEqual(parts.sort(), [333, 333, 334]);
  assert.deepEqual(allocate(0, [5, 5]), [0, 0]);
});

test('dates: month-end clamping, diff, tz today', () => {
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(addMonths('2028-01-31', 1), '2028-02-29');
  assert.equal(addDays('2026-12-30', 3), '2027-01-02');
  assert.equal(diffDays('2026-03-01', '2026-03-10'), 9);
  assert.equal(isIsoDate('2026-02-30'), false);
  // 23:30 UTC on Mar 9 is already Mar 10 in Tokyo
  assert.equal(todayIn('Asia/Tokyo', new Date('2026-03-09T23:30:00Z')), '2026-03-10');
  assert.equal(todayIn('America/New_York', new Date('2026-03-10T03:00:00Z')), '2026-03-09');
});

test('invoice: item spec parsing reads numbers from the right', () => {
  assert.deepEqual(parseItemSpec('Logo design:2:450'), { description: 'Logo design', quantity: 2, unitPrice: '450' });
  assert.deepEqual(parseItemSpec('Consulting: phase 2:1.5:120:20'), { description: 'Consulting: phase 2', quantity: 1.5, unitPrice: '120', taxRate: 20 });
  assert.throws(() => parseItemSpec('nothing'));
  assert.throws(() => normaliseItems([{ description: '', quantity: 1, unitPrice: 1 }], 'USD'));
  assert.throws(() => normaliseItems([{ description: 'x', quantity: 0, unitPrice: 1 }], 'USD'));
});

test('invoice: totals with discount before tax and mixed tax rates', () => {
  const inv = {
    currency: 'EUR',
    items: normaliseItems(
      [
        { description: 'Dev', quantity: 10, unitPrice: 100, taxRate: 20 },
        { description: 'Books', quantity: 1, unitPrice: 50, taxRate: 5.5 },
      ],
      'EUR',
    ),
    discount: { type: 'percent', value: 10 },
    payments: [{ amount: 10000 }],
    fees: [],
  };
  const t = computeTotals(inv);
  assert.equal(t.subtotal, 105000);
  assert.equal(t.discount, 10500);
  assert.deepEqual(t.taxes.map((x) => [x.rate, x.base, x.amount]), [[5.5, 4500, 248], [20, 90000, 18000]]);
  assert.equal(t.total, 105000 - 10500 + 18248);
  assert.equal(t.balance, t.total - 10000);
  // fixed discount spread across lines exactly
  const t2 = computeTotals({ ...inv, discount: { type: 'fixed', value: 1001 }, payments: [] });
  assert.equal(t2.lines.reduce((a, l) => a + l.discount, 0), 1001);
  // fractional quantities round per line
  const t3 = computeTotals({ currency: 'USD', items: [{ description: 'h', quantity: 1.5, unitPrice: 3333, taxRate: 0 }], payments: [], fees: [] });
  assert.equal(t3.total, 5000);
});

test('invoice: derived status', () => {
  const base = { currency: 'USD', items: [{ description: 'x', quantity: 1, unitPrice: 1000, taxRate: 0 }], payments: [], fees: [], issueDate: '2026-03-01', dueDate: '2026-03-15' };
  assert.equal(invoiceState({ ...base, status: 'draft' }, '2026-04-01').status, 'draft');
  assert.equal(invoiceState({ ...base, status: 'sent' }, '2026-03-10').status, 'sent');
  assert.equal(invoiceState({ ...base, status: 'sent', payments: [{ amount: 400 }] }, '2026-03-10').status, 'partial');
  const late = invoiceState({ ...base, status: 'sent', payments: [{ amount: 400 }] }, '2026-03-20');
  assert.equal(late.status, 'overdue');
  assert.equal(late.daysOverdue, 5);
  assert.equal(invoiceState({ ...base, status: 'sent', payments: [{ amount: 1000 }] }, '2026-03-20').status, 'paid');
  assert.equal(invoiceState({ ...base, status: 'void' }, '2026-03-20').status, 'void');
});

test('invoice: late fees are idempotent, monthly, never compounded', () => {
  const inv = { currency: 'USD', status: 'sent', items: [{ description: 'x', quantity: 1, unitPrice: 100000, taxRate: 0 }], payments: [], fees: [], issueDate: '2026-01-01', dueDate: '2026-01-15' };
  const cfg = { enabled: true, autoApply: true, type: 'percent', value: 1.5, graceDays: 7, recurring: 'monthly', maxCount: 3 };
  assert.deepEqual(pendingLateFees(inv, '2026-01-22', cfg), []); // inside grace
  const f1 = pendingLateFees(inv, '2026-01-23', cfg);
  assert.deepEqual(f1.map((f) => [f.key, f.amount]), [['late-1', 1500]]);
  inv.fees.push(...f1);
  assert.deepEqual(pendingLateFees(inv, '2026-01-30', cfg), []);
  const f2 = pendingLateFees(inv, '2026-02-22', cfg);
  assert.deepEqual(f2.map((f) => [f.key, f.amount]), [['late-2', 1500]]);
  inv.fees.push(...f2);
  assert.equal(pendingLateFees(inv, '2026-12-31', cfg).length, 1); // capped at maxCount 3
  assert.deepEqual(pendingLateFees(inv, '2026-12-31', { ...cfg, autoApply: false }), []);
  assert.deepEqual(pendingLateFees(inv, '2026-02-01', { ...cfg, type: 'fixed', value: 25, recurring: 'once' }).length, 0);
});

test('invoice: numbering patterns', () => {
  assert.equal(formatNumber('INV-{YYYY}-{SEQ:4}', 7, '2026-05-02'), 'INV-2026-0007');
  assert.equal(formatNumber('{YY}{MM}-{SEQ:3}', 12, '2026-05-02'), '2605-012');
  assert.equal(sequenceScope('INV-{YYYY}-{SEQ}', '2026-05-02'), '2026');
  assert.equal(sequenceScope('A{SEQ:5}', '2026-05-02'), 'all');
});

test('csv parsing: quotes, semicolons, EU amounts', () => {
  assert.deepEqual(parseCsv('a,b\n"x, y","he said ""hi"""\r\n'), [['a', 'b'], ['x, y', 'he said "hi"']]);
  assert.deepEqual(parseCsv('a;b\n1.234,50;2\n'), [['a', 'b'], ['1.234,50', '2']]);
  assert.equal(parseLooseAmount('1.234,50'), '1234.50');
  assert.equal(parseLooseAmount('$1,234.50'), '1234.50');
  assert.equal(parseLooseAmount('950'), '950');
  assert.deepEqual(parseDiscount('10%', 'USD'), { type: 'percent', value: 10 });
  assert.deepEqual(parseDiscount('50', 'USD'), { type: 'fixed', value: 5000 });
  assert.equal(parseDiscount('', 'USD'), null);
});

test('AI guard: exact facts only', () => {
  const facts = { number: 'INV-1', amount: '$1,200.00' };
  const ok = JSON.stringify({ subject: 'Invoice INV-1', body: 'Hi Ada, invoice INV-1 for $1,200.00 is open.' });
  assert.equal(guardCopy(ok, facts).subject, 'Invoice INV-1');
  assert.equal(guardCopy('```json\n' + ok + '\n```', facts).body.includes('$1,200.00'), true);
  assert.throws(() => guardCopy(JSON.stringify({ subject: 'x', body: 'invoice INV-1 for $1,300.00' }), facts), /amount/);
  assert.throws(() => guardCopy(JSON.stringify({ subject: 'INV-1', body: 'pay $1,200.00 now, plus $50.00 interest' }), facts), /unexpected amount/);
  assert.throws(() => guardCopy(JSON.stringify({ subject: 'INV-1', body: '$1,200.00 at https://evil.test' }), facts), /links/);
  assert.throws(() => guardCopy(JSON.stringify({ subject: 'Hello', body: 'please pay $1,200.00' }), facts), /invoice number/);
  assert.throws(() => guardCopy('not json', facts));
});

test('aging buckets', () => {
  assert.deepEqual([0, 1, 30, 31, 60, 61, 90, 91].map(bucketFor), ['current', '1-30', '1-30', '31-60', '31-60', '61-90', '61-90', '90+']);
});
