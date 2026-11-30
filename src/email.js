// @ts-check
import { formatMoney } from './money.js';
import { formatDate } from './dates.js';
import { invoiceState } from './invoice.js';
import { paymentUrlFor } from './pdf.js';
import { t, fill, localeFor } from './i18n.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] || c);

/** First name for greetings: "Jane Doe" -> "Jane"; falls back to the company. */
export function greetingName(client) {
  const n = String(client?.contactName || client?.name || client?.company || '').trim();
  return n.split(/\s+/)[0] || 'there';
}

/** Template key for a reminder: before the due date, on it, or by tone after it. */
export function reminderTemplate(step, daysFromDue) {
  if (daysFromDue < 0) return 'upcoming';
  if (daysFromDue === 0) return 'due';
  const tone = step?.tone || 'polite';
  return ['polite', 'firm', 'final'].includes(tone) ? tone : 'polite';
}

/** Facts shared by every email about one invoice. */
export function invoiceFacts({ invoice, client, business, today }) {
  const lang = client?.language || business.language || 'en';
  const locale = localeFor(lang, business.locale);
  const st = invoiceState(invoice, today);
  const money = (m) => formatMoney(m, invoice.currency, locale);
  return {
    lang,
    locale,
    st,
    vars: {
      client: greetingName(client),
      number: invoice.number,
      amount: money(Math.max(st.balance, 0)),
      total: money(st.total + st.fees),
      balance: money(Math.max(st.balance, 0)),
      due: formatDate(invoice.dueDate, locale),
      days: Math.abs(st.daysOverdue || st.daysUntilDue || 0),
      business: business.name,
    },
    payUrl: st.balance > 0 ? paymentUrlFor(invoice, business, st.balance, client) : '',
    money,
  };
}

function htmlLayout({ business, paragraphs, summary, payUrl, payLabel, footerNote, signoff }) {
  const brand = /^#[0-9a-f]{6}$/i.test(business.brandColor || '') ? business.brandColor : '#4F46E5';
  const ps = paragraphs.map((p) => `<p style="margin:0 0 14px;line-height:1.55">${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
  const rows = (summary || [])
    .map(([k, v, strong]) => `<tr><td style="padding:6px 0;color:#6B7280">${esc(k)}</td><td style="padding:6px 0;text-align:right;${strong ? `font-weight:700;color:${brand};font-size:16px` : 'color:#111827'}">${esc(v)}</td></tr>`)
    .join('');
  const button = payUrl
    ? `<p style="margin:22px 0"><a href="${esc(payUrl)}" style="background:${brand};color:#fff;text-decoration:none;padding:12px 22px;border-radius:6px;font-weight:600;display:inline-block">${esc(payLabel)}</a></p>`
    : '';
  return `<!doctype html><html><body style="margin:0;background:#F3F4F6;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#111827">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:10px;overflow:hidden">
<tr><td style="background:${brand};height:6px"></td></tr>
<tr><td style="padding:26px 30px 8px;font-size:18px;font-weight:700;color:${brand}">${esc(business.name)}</td></tr>
<tr><td style="padding:8px 30px 4px;font-size:15px">${ps}
${rows ? `<table role="presentation" width="100%" style="border-top:1px solid #E5E7EB;border-bottom:1px solid #E5E7EB;margin:8px 0;font-size:14px">${rows}</table>` : ''}
${button}
<p style="margin:18px 0 4px;line-height:1.5">${esc(signoff)}<br>${esc(business.mail?.fromName || business.name)}</p></td></tr>
<tr><td style="padding:14px 30px 24px;font-size:12px;color:#6B7280">${esc(footerNote || '')}</td></tr>
</table></td></tr></table></body></html>`;
}

function textLayout({ paragraphs, summary, payUrl, payLabel, footerNote, signoff, business }) {
  const lines = [...paragraphs];
  if (summary?.length) lines.push(summary.map(([k, v]) => `${k}: ${v}`).join('\n'));
  if (payUrl) lines.push(`${payLabel}: ${payUrl}`);
  lines.push(`${signoff}\n${business.mail?.fromName || business.name}`);
  if (footerNote) lines.push(`--\n${footerNote}`);
  return lines.join('\n\n') + '\n';
}

/**
 * Build {subject, text, html} for an invoice-related email.
 * kind: 'invoice' | 'reminder' | 'thanks'
 * For reminders, `override` ({subject, body}) carries AI-written copy that already passed the guard.
 */
export function composeInvoiceEmail({ kind, invoice, client, business, today, step, newFee, payment, override }) {
  const f = invoiceFacts({ invoice, client, business, today });
  const E = t(f.lang).email;
  const daysFromDue = -(f.st.daysUntilDue ?? 0) || f.st.daysOverdue || 0;
  let subject;
  let body;
  if (kind === 'invoice') {
    subject = fill(E.invoiceSubject, f.vars);
    body = fill(E.invoiceBody, f.vars);
  } else if (kind === 'thanks') {
    const vars = { ...f.vars, amount: f.money(payment?.amount ?? 0) };
    subject = fill(E.thanksSubject, vars);
    body = fill(E.thanksBody, vars) + (f.st.balance > 0 ? `\n\n${fill(E.thanksPartial, vars)}` : '');
  } else {
    const key = reminderTemplate(step, daysFromDue);
    subject = override?.subject || fill(E[`${key}Subject`], f.vars);
    body = override?.body || fill(E[`${key}Body`], f.vars);
    if (newFee) body += `\n\n${fill(E.feeLine, { fee: f.money(newFee) })}`;
    else if (business.lateFee?.enabled && daysFromDue > 0 && ['firm', 'final'].includes(key)) body += `\n\n${E.feeWarning}`;
  }
  const paragraphs = body.split(/\n{2,}/);
  const summary =
    kind === 'thanks'
      ? [[E.invoice, invoice.number], [E.balance, f.vars.balance, true]]
      : [[E.invoice, invoice.number], [E.dueOn, f.vars.due], [E.balance, f.vars.amount, true]];
  const payUrl = kind === 'thanks' ? '' : f.payUrl;
  const footerNote = kind === 'reminder' ? E.alreadyPaid : '';
  const parts = { business, paragraphs, summary, payUrl, payLabel: E.payButton, footerNote, signoff: E.signoff };
  return { subject, text: textLayout(parts), html: htmlLayout(parts), lang: f.lang, facts: f };
}

export function composeStatementEmail({ client, business, totalText }) {
  const lang = client?.language || business.language || 'en';
  const E = t(lang).email;
  const vars = { client: greetingName(client), business: business.name, amount: totalText };
  const parts = { business, paragraphs: fill(E.statementBody, vars).split(/\n{2,}/), summary: [], payUrl: '', payLabel: '', footerNote: '', signoff: E.signoff };
  return { subject: fill(E.statementSubject, vars), text: textLayout(parts), html: htmlLayout(parts) };
}

/** Envelope (from / to / cc / bcc / reply-to) shared by all outgoing emails. */
export function envelope({ business, client, env = {} }) {
  const fromEmail = business.mail?.fromEmail || env.SMTP_FROM || business.email || env.SMTP_USER;
  const fromName = business.mail?.fromName || business.name;
  const owner = business.mail?.replyTo || business.email || fromEmail;
  return {
    from: { name: fromName, address: fromEmail },
    to: client.email,
    cc: (client.cc || []).filter(Boolean),
    bcc: business.mail?.bccOwner ? owner : undefined,
    replyTo: business.mail?.replyTo || undefined,
  };
}
