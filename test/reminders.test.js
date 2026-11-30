import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planReminders } from '../src/reminders.js';
import { DEFAULT_BUSINESS } from '../src/store.js';

const business = (over = {}) => ({ ...DEFAULT_BUSINESS, reminders: { ...DEFAULT_BUSINESS.reminders, skipWeekends: false, ...over } });
const client = { id: 'c1', name: 'Ada', email: 'ada@x.test' };
const inv = (over = {}) => ({
  id: 'i1', number: 'INV-1', clientId: 'c1', currency: 'USD', status: 'sent', issueDate: '2026-03-01', dueDate: '2026-03-15', sentAt: '2026-03-01T10:00:00Z',
  items: [{ description: 'x', quantity: 1, unitPrice: 10000, taxRate: 0 }], payments: [], fees: [], reminders: [], ...over,
});
const db = (invoices, clients = [client]) => ({ clients, invoices });
const keys = (p) => p.due.map((d) => d.step.key);
const reasons = (p) => p.skipped.map((s) => s.reason);

test('picks the step for the day relative to the due date', () => {
  assert.deepEqual(keys(planReminders(db([inv()]), business(), '2026-03-12')), ['pre-3']);
  assert.deepEqual(keys(planReminders(db([inv()]), business(), '2026-03-15')), ['due']);
  assert.deepEqual(keys(planReminders(db([inv()]), business(), '2026-03-18')), ['late-3']);
  assert.match(reasons(planReminders(db([inv()]), business(), '2026-03-05'))[0], /^next_step_pre-3_on_2026-03-12$/);
});

test('a missed week sends only the latest step, never a burst', () => {
  const p = planReminders(db([inv()]), business(), '2026-04-20'); // 36 days late, nothing sent yet
  assert.deepEqual(keys(p), ['late-30']);
});

test('never repeats a step; "sending" (crash mid-send) counts as sent', () => {
  const i = inv({ reminders: [{ key: 'late-3', status: 'sending', at: '2026-03-18T09:00:00Z' }] });
  assert.deepEqual(keys(planReminders(db([i]), business(), '2026-03-21')), []);
  assert.deepEqual(keys(planReminders(db([i]), business(), '2026-03-22')), ['late-7']);
});

test('failed steps are retried on the next run', () => {
  const i = inv({ reminders: [{ key: 'late-3', status: 'failed', at: '2026-03-18T09:00:00Z' }] });
  assert.deepEqual(keys(planReminders(db([i]), business(), '2026-03-19')), ['late-3']);
});

test('respects minimum gap between emails', () => {
  const i = inv({ reminders: [{ key: 'due', status: 'sent', at: '2026-03-17T09:00:00Z' }] }); // sent late (catch-up)
  assert.deepEqual(reasons(planReminders(db([i]), business(), '2026-03-18')), ['too_soon_last_email_1d_ago']);
  assert.deepEqual(keys(planReminders(db([i]), business(), '2026-03-19')), ['late-3']);
});

test('skips pre-due steps that are older than the invoice itself', () => {
  const i = inv({ issueDate: '2026-03-14', sentAt: '2026-03-14T10:00:00Z' });
  const p = planReminders(db([i]), business(), '2026-03-15');
  assert.deepEqual(keys(p), []); // gap from invoice email is 1 day
  assert.deepEqual(keys(planReminders(db([i]), business(), '2026-03-16')), ['due']);
});

test('paid, draft, void, paused and opted-out invoices are left alone', () => {
  const today = '2026-03-20';
  assert.deepEqual(planReminders(db([inv({ payments: [{ amount: 10000 }] })]), business(), today).due, []);
  assert.deepEqual(planReminders(db([inv({ status: 'draft' })]), business(), today).due, []);
  assert.deepEqual(planReminders(db([inv({ status: 'void' })]), business(), today).due, []);
  assert.deepEqual(reasons(planReminders(db([inv({ remindersPaused: true })]), business(), today)), ['paused']);
  assert.deepEqual(reasons(planReminders(db([inv()], [{ ...client, reminders: false }]), business(), today)), ['client_opted_out']);
  assert.deepEqual(reasons(planReminders(db([inv()], [{ ...client, email: '' }]), business(), today)), ['no_client_email']);
  assert.deepEqual(reasons(planReminders(db([inv()]), business({ enabled: false }), today)), ['reminders_disabled']);
});

test('weekends and max per run', () => {
  assert.deepEqual(reasons(planReminders(db([inv()]), business({ skipWeekends: true }), '2026-03-21')), ['weekend']); // Saturday
  const many = Array.from({ length: 5 }, (_, k) => inv({ id: `i${k}`, number: `INV-${k}`, dueDate: `2026-03-0${k + 1}` }));
  const p = planReminders(db(many), business({ maxPerRun: 2 }), '2026-03-20');
  assert.equal(p.due.length, 2);
  assert.deepEqual(p.due.map((d) => d.invoice.number), ['INV-0', 'INV-1']); // most overdue first
  assert.equal(reasons(p).filter((r) => r === 'max_per_run').length, 3);
});

test('force sends a manual reminder once per day', () => {
  const i = inv();
  const p = planReminders(db([i]), business(), '2026-03-05', { only: i, force: true });
  assert.equal(p.due.length, 1);
  assert.equal(p.due[0].step.key, 'manual-2026-03-05');
  i.reminders.push({ key: 'manual-2026-03-05', status: 'sent', at: '2026-03-05T10:00:00Z' });
  assert.deepEqual(reasons(planReminders(db([i]), business(), '2026-03-05', { only: i, force: true })), ['already_sent_today']);
});
