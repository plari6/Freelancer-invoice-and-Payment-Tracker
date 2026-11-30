// @ts-check
import { allocate, roundMinor, toMinor } from './money.js';
import { addDays, diffDays, assertDate } from './dates.js';

/**
 * @typedef {{ description: string, quantity: number, unitPrice: number, taxRate?: number, unit?: string }} LineItem
 * @typedef {{ type: 'percent' | 'fixed', value: number }} Discount
 * @typedef {{ id: string, amount: number, date: string, method?: string, reference?: string }} Payment
 * @typedef {{ key: string, label: string, amount: number, date: string }} Fee
 * @typedef {{ key: string, status: 'sending' | 'sent' | 'failed', at: string, tone?: string, messageId?: string, error?: string, ai?: string }} ReminderLog
 * @typedef {{
 *   id: string, number: string, clientId: string, currency: string, issueDate: string, dueDate: string,
 *   status: 'draft' | 'sent' | 'void', items: LineItem[], discount?: Discount | null, notes?: string, terms?: string,
 *   poNumber?: string, payments: Payment[], fees: Fee[], reminders: ReminderLog[], remindersPaused?: boolean,
 *   paymentUrl?: string, recurringId?: string, sentAt?: string, paidAt?: string, voidedAt?: string,
 *   createdAt: string, updatedAt: string, history: { at: string, event: string, detail?: string }[]
 * }} Invoice
 */

/** Validate and normalise line items coming from the CLI, API or JSON files (prices in major units). */
export function normaliseItems(rawItems, currency, defaultTaxRate = 0) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) throw new Error('An invoice needs at least one line item');
  return rawItems.map((it, i) => {
    const description = String(it.description ?? '').trim();
    if (!description) throw new Error(`Line ${i + 1}: description is required`);
    const quantity = Number(it.quantity ?? 1);
    if (!Number.isFinite(quantity) || quantity <= 0) throw new Error(`Line ${i + 1}: quantity must be > 0`);
    const unitPrice = Number.isInteger(it.unitPriceMinor) ? it.unitPriceMinor : toMinor(it.unitPrice ?? it.price ?? it.rate, currency);
    const taxRate = Number(it.taxRate ?? defaultTaxRate ?? 0);
    if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) throw new Error(`Line ${i + 1}: taxRate must be 0-100`);
    return { description, quantity, unitPrice, taxRate, ...(it.unit ? { unit: String(it.unit) } : {}) };
  });
}

/**
 * Parse "Logo design:2:450" / "Hosting:1:20:0" (description:qty:price[:taxRate]) from the CLI.
 * Descriptions may contain ":" - numbers are read from the right.
 */
export function parseItemSpec(spec) {
  const parts = String(spec).split(':');
  if (parts.length < 3) throw new Error(`Item "${spec}" must look like "Description:qty:price[:taxRate]"`);
  const nums = [];
  while (parts.length > 1 && nums.length < 3 && /^\s*-?[\d.,]+\s*$/.test(parts[parts.length - 1])) nums.unshift(parts.pop());
  if (nums.length < 2) throw new Error(`Item "${spec}" must look like "Description:qty:price[:taxRate]"`);
  const [quantity, price, taxRate] = nums;
  return { description: parts.join(':').trim(), quantity: Number(quantity), unitPrice: price.replace(/,/g, ''), ...(taxRate !== undefined ? { taxRate: Number(taxRate) } : {}) };
}

/** All totals in minor units. Discount is applied before tax, spread over the lines. */
export function computeTotals(inv) {
  const gross = inv.items.map((it) => roundMinor(it.quantity * it.unitPrice));
  const subtotal = gross.reduce((a, b) => a + b, 0);
  let discountTotal = 0;
  if (inv.discount && inv.discount.value > 0) {
    discountTotal = inv.discount.type === 'percent' ? roundMinor((subtotal * Math.min(inv.discount.value, 100)) / 100) : Math.min(inv.discount.value, subtotal);
  }
  const lineDiscounts = allocate(discountTotal, gross);
  /** @type {Map<number, number>} */
  const bases = new Map();
  const lines = inv.items.map((it, i) => {
    const net = gross[i] - lineDiscounts[i];
    const rate = it.taxRate || 0;
    bases.set(rate, (bases.get(rate) || 0) + net);
    return { ...it, amount: gross[i], discount: lineDiscounts[i], net };
  });
  const taxes = [...bases.entries()]
    .filter(([rate]) => rate > 0)
    .sort((a, b) => a[0] - b[0])
    .map(([rate, base]) => ({ rate, base, amount: roundMinor((base * rate) / 100) }));
  const tax = taxes.reduce((a, t) => a + t.amount, 0);
  const total = subtotal - discountTotal + tax;
  const fees = (inv.fees || []).reduce((a, f) => a + f.amount, 0);
  const paid = (inv.payments || []).reduce((a, p) => a + p.amount, 0);
  return { lines, subtotal, discount: discountTotal, taxes, tax, total, fees, paid, balance: total + fees - paid };
}

/**
 * Status as the client sees it today.
 * Stored status is only draft / sent / void; paid, partial and overdue are derived from payments and dates.
 */
export function invoiceState(inv, today) {
  const t = computeTotals(inv);
  const daysOverdue = Math.max(0, diffDays(inv.dueDate, today));
  if (inv.status === 'void') return { status: 'void', ...t, daysOverdue: 0, overdue: false };
  if (inv.status === 'draft') return { status: 'draft', ...t, daysOverdue: 0, overdue: false };
  if (t.balance <= 0) return { status: 'paid', ...t, daysOverdue: 0, overdue: false };
  const overdue = daysOverdue > 0;
  const status = overdue ? 'overdue' : t.paid > 0 ? 'partial' : 'sent';
  return { status, ...t, daysOverdue, overdue, daysUntilDue: diffDays(today, inv.dueDate) };
}

export function dueDateFor(issueDate, termsDays) {
  return addDays(assertDate(issueDate, 'issue date'), Math.max(0, Number(termsDays) || 0));
}

/**
 * Late fees that should exist by `today` but are not on the invoice yet.
 * One fee per period ("once" = one fee, "monthly" = one per 30 days late), idempotent by key.
 * Percent fees are charged on the unpaid invoice amount (fees are never compounded).
 */
export function pendingLateFees(inv, today, lateFee) {
  if (!lateFee?.enabled || !lateFee.autoApply) return [];
  const st = invoiceState(inv, today);
  if (st.status !== 'overdue') return [];
  const grace = Number(lateFee.graceDays || 0);
  const late = st.daysOverdue - grace;
  if (late <= 0) return [];
  const periods = lateFee.recurring === 'monthly' ? Math.floor((late - 1) / 30) + 1 : 1;
  const max = Math.min(periods, Number(lateFee.maxCount || 12));
  const have = new Set((inv.fees || []).map((f) => f.key));
  const principal = Math.max(0, st.total - st.paid);
  /** @type {Fee[]} */
  const out = [];
  for (let n = 1; n <= max; n++) {
    const key = `late-${n}`;
    if (have.has(key)) continue;
    const amount = lateFee.type === 'percent' ? roundMinor((principal * Number(lateFee.value)) / 100) : toMinor(lateFee.value, inv.currency);
    if (amount <= 0) continue;
    out.push({ key, label: lateFee.label || 'Late payment fee', amount, date: addDays(inv.dueDate, grace + 1 + (n - 1) * 30) });
  }
  return out;
}

/** Next invoice number from a pattern: {YYYY} {YY} {MM} {SEQ} {SEQ:4}. Sequence resets per year when the pattern uses the year. */
export function formatNumber(pattern, seq, issueDate) {
  const [y, m] = issueDate.split('-');
  return String(pattern || 'INV-{YYYY}-{SEQ:4}')
    .replace(/\{YYYY\}/g, y)
    .replace(/\{YY\}/g, y.slice(2))
    .replace(/\{MM\}/g, m)
    .replace(/\{SEQ(?::(\d+))?\}/g, (_, w) => String(seq).padStart(Number(w || 1), '0'));
}

export function sequenceScope(pattern, issueDate) {
  return /\{YYYY\}|\{YY\}/.test(pattern || 'INV-{YYYY}-{SEQ:4}') ? issueDate.slice(0, 4) : 'all';
}
