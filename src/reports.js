// @ts-check
import { invoiceState } from './invoice.js';
import { addDays } from './dates.js';
import { formatMoney, fromMinor } from './money.js';
import { clientHistory } from './reminders.js';

export const BUCKETS = ['current', '1-30', '31-60', '61-90', '90+'];

export function bucketFor(daysOverdue) {
  if (daysOverdue <= 0) return 'current';
  if (daysOverdue <= 30) return '1-30';
  if (daysOverdue <= 60) return '31-60';
  if (daysOverdue <= 90) return '61-90';
  return '90+';
}

/** Accounts-receivable snapshot, per currency (amounts never mixed across currencies). */
export function agingReport(db, today) {
  const byCurrency = {};
  const clients = new Map(db.clients.map((c) => [c.id, c]));
  const perClient = new Map();
  const month = today.slice(0, 7);
  const in30 = addDays(today, 30);
  for (const inv of db.invoices) {
    const st = invoiceState(inv, today);
    const cur = (byCurrency[inv.currency] ||= {
      currency: inv.currency,
      buckets: Object.fromEntries(BUCKETS.map((b) => [b, 0])),
      outstanding: 0,
      overdue: 0,
      dueNext30: 0,
      collectedThisMonth: 0,
      invoicedThisMonth: 0,
      openCount: 0,
      overdueCount: 0,
    });
    for (const p of inv.payments || []) if (p.date.slice(0, 7) === month) cur.collectedThisMonth += p.amount;
    if (inv.status !== 'draft' && inv.status !== 'void' && inv.issueDate.slice(0, 7) === month) cur.invoicedThisMonth += st.total;
    if (!['sent', 'partial', 'overdue'].includes(st.status)) continue;
    cur.openCount++;
    cur.outstanding += st.balance;
    cur.buckets[bucketFor(st.daysOverdue)] += st.balance;
    if (st.overdue) {
      cur.overdue += st.balance;
      cur.overdueCount++;
    } else if (inv.dueDate <= in30) cur.dueNext30 += st.balance;
    const key = `${inv.clientId}|${inv.currency}`;
    const row = perClient.get(key) || { clientId: inv.clientId, client: clients.get(inv.clientId)?.company || clients.get(inv.clientId)?.name || '?', currency: inv.currency, outstanding: 0, overdue: 0, oldestDaysOverdue: 0, invoices: 0 };
    row.outstanding += st.balance;
    if (st.overdue) row.overdue += st.balance;
    row.oldestDaysOverdue = Math.max(row.oldestDaysOverdue, st.daysOverdue);
    row.invoices++;
    perClient.set(key, row);
  }
  const clientsOut = [...perClient.values()]
    .map((r) => ({ ...r, history: clientHistory(db, r.clientId) }))
    .sort((a, b) => b.overdue - a.overdue || b.outstanding - a.outstanding);
  return { today, currencies: Object.values(byCurrency), clients: clientsOut };
}

export function formatAging(report, locale = 'en-US') {
  const lines = [`Accounts receivable as of ${report.today}`];
  if (!report.currencies.length) return lines.concat('No invoices yet.').join('\n');
  for (const c of report.currencies) {
    const m = (v) => formatMoney(v, c.currency, locale);
    lines.push(
      '',
      `${c.currency}: outstanding ${m(c.outstanding)} in ${c.openCount} invoice(s), overdue ${m(c.overdue)} (${c.overdueCount})`,
      `  due in next 30 days ${m(c.dueNext30)} | invoiced this month ${m(c.invoicedThisMonth)} | collected this month ${m(c.collectedThisMonth)}`,
      `  aging: ${BUCKETS.map((b) => `${b} ${m(c.buckets[b])}`).join(' | ')}`,
    );
  }
  if (report.clients.length) {
    lines.push('', 'By client (most overdue first):');
    for (const r of report.clients) {
      const h = r.history;
      const habit = h.invoicesPaid ? `, pays in ~${h.avgDaysToPay}d${h.paidLateCount ? `, late ${h.paidLateCount}/${h.invoicesPaid}` : ''}` : '';
      lines.push(`  ${r.client.padEnd(26)} ${formatMoney(r.outstanding, r.currency, locale).padStart(14)} open, ${formatMoney(r.overdue, r.currency, locale).padStart(14)} overdue${r.oldestDaysOverdue ? ` (oldest ${r.oldestDaysOverdue}d)` : ''}${habit}`);
    }
  }
  return lines.join('\n');
}

const csvCell = (v) => {
  const s = String(v ?? '');
  // Leading = + - @ would run as a formula in Excel/Sheets.
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function invoicesCsv(db, today) {
  const clients = new Map(db.clients.map((c) => [c.id, c]));
  const head = ['number', 'client', 'client_email', 'currency', 'issue_date', 'due_date', 'status', 'days_overdue', 'subtotal', 'discount', 'tax', 'total', 'fees', 'paid', 'balance', 'paid_at', 'reminders_sent'];
  const rows = db.invoices.map((inv) => {
    const st = invoiceState(inv, today);
    const c = clients.get(inv.clientId);
    const d = (m) => fromMinor(m, inv.currency);
    return [inv.number, c?.company || c?.name, c?.email, inv.currency, inv.issueDate, inv.dueDate, st.status, st.daysOverdue, d(st.subtotal), d(st.discount), d(st.tax), d(st.total), d(st.fees), d(st.paid), d(st.balance), inv.paidAt?.slice(0, 10) || '', (inv.reminders || []).filter((r) => r.status === 'sent').length];
  });
  return [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

