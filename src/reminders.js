// @ts-check
import { diffDays, weekdayOf, addDays } from './dates.js';
import { invoiceState } from './invoice.js';

/**
 * Decide which reminders go out today. Pure function: no I/O.
 *
 * Rules (each skip carries a reason so the owner can see why nothing was sent):
 *  - only open invoices (sent / partial / overdue) with a balance and a client email
 *  - not paused per invoice, not opted out per client
 *  - steps are relative to the due date (offsetDays -3 = three days before)
 *  - at most ONE email per invoice per run: the latest step that is due and newer than
 *    anything already sent (a missed run never fires a burst of three reminders)
 *  - a step is never sent twice; a step stuck in "sending" (crash mid-send) counts as sent
 *  - pre-due steps are skipped when the invoice itself went out after that step's date
 *  - minGapDays since the last email about the invoice (invoice email or reminder)
 *  - optional: no reminders on weekends
 */
export function planReminders(db, business, today, { only, force = false } = {}) {
  const cfg = business.reminders || {};
  const schedule = [...(cfg.schedule || [])].sort((a, b) => a.offsetDays - b.offsetDays);
  const due = [];
  const skipped = [];
  const weekend = [0, 6].includes(weekdayOf(today));
  const clients = new Map(db.clients.map((c) => [c.id, c]));

  for (const inv of db.invoices) {
    if (only && inv.id !== only.id) continue;
    const st = invoiceState(inv, today);
    if (!['sent', 'partial', 'overdue'].includes(st.status)) continue;
    const client = clients.get(inv.clientId);
    const skip = (reason) => skipped.push({ invoice: inv.number, reason });

    if (!cfg.enabled && !force) {
      skip('reminders_disabled');
      continue;
    }
    if (!client?.email) {
      skip('no_client_email');
      continue;
    }
    if (inv.remindersPaused && !force) {
      skip('paused');
      continue;
    }
    if (client.reminders === false && !force) {
      skip('client_opted_out');
      continue;
    }

    const daysFromDue = diffDays(inv.dueDate, today);
    const logged = inv.reminders || [];
    const done = new Set(logged.filter((r) => r.status === 'sent' || r.status === 'sending').map((r) => r.key));
    const maxDoneOffset = Math.max(-Infinity, ...schedule.filter((s) => done.has(s.key)).map((s) => s.offsetDays));
    const sentDay = (inv.sentAt || inv.issueDate).slice(0, 10);
    const candidates = schedule.filter((s) => s.offsetDays <= daysFromDue && !done.has(s.key) && s.offsetDays > maxDoneOffset && addDays(inv.dueDate, s.offsetDays) >= sentDay);
    let step = candidates[candidates.length - 1];

    if (force && !step) {
      // Manual "remind now": reuse the most fitting step, marked as manual.
      const fitting = schedule.filter((s) => s.offsetDays <= daysFromDue).pop() || schedule[0];
      step = { ...(fitting || { tone: 'polite' }), key: `manual-${today}` };
      if (done.has(step.key)) {
        skip('already_sent_today');
        continue;
      }
    }
    if (!step) {
      const next = schedule.find((s) => s.offsetDays > daysFromDue && !done.has(s.key));
      skip(next ? `next_step_${next.key}_on_${addDays(inv.dueDate, next.offsetDays)}` : 'schedule_complete');
      continue;
    }
    if (weekend && cfg.skipWeekends && !force) {
      skip('weekend');
      continue;
    }
    const lastContact = [sentDay, ...logged.filter((r) => r.status !== 'failed').map((r) => r.at.slice(0, 10))].sort().pop() || sentDay;
    const gap = diffDays(lastContact, today);
    if (!force && gap < (cfg.minGapDays ?? 2)) {
      skip(`too_soon_last_email_${gap}d_ago`);
      continue;
    }
    // Do not chase an invoice the same day it was sent.
    if (!force && sentDay === today) {
      skip('invoice_sent_today');
      continue;
    }
    if (logged.some((r) => r.key === step.key && r.status === 'failed') && logged.filter((r) => r.key === step.key).length >= 3) {
      skip(`step_${step.key}_failed_3_times`);
      continue;
    }
    due.push({ invoice: inv, client, step, state: st });
  }

  const max = cfg.maxPerRun ?? 50;
  // Most overdue first, so the cap never starves the oldest debts.
  due.sort((a, b) => b.state.daysOverdue - a.state.daysOverdue || b.state.balance - a.state.balance);
  for (const d of due.slice(max)) skipped.push({ invoice: d.invoice.number, reason: 'max_per_run' });
  return { due: due.slice(0, max), skipped };
}

/** Payment behaviour of a client, used for AI tone and the client report. */
export function clientHistory(db, clientId) {
  const paid = db.invoices.filter((i) => i.clientId === clientId && i.paidAt && i.status !== 'void');
  const lateDays = paid.map((i) => diffDays(i.dueDate, i.paidAt.slice(0, 10)));
  const late = lateDays.filter((d) => d > 0);
  return {
    invoicesPaid: paid.length,
    paidLateCount: late.length,
    avgDaysLate: late.length ? Math.round(late.reduce((a, b) => a + b, 0) / late.length) : null,
    avgDaysToPay: paid.length ? Math.round(paid.map((i) => diffDays(i.issueDate, i.paidAt.slice(0, 10))).reduce((a, b) => a + b, 0) / paid.length) : null,
  };
}
