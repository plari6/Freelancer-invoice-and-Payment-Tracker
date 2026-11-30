#!/usr/bin/env node
// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command, Option } from 'commander';
import dotenv from 'dotenv';
import { createApp } from '../src/app.js';
import { createStore } from '../src/store.js';
import { parseItemSpec } from '../src/invoice.js';
import { formatMoney } from '../src/money.js';
import { isIsoDate, todayIn } from '../src/dates.js';
import { formatAging } from '../src/reports.js';
import { createServer, startScheduler } from '../src/server.js';
import { seedDemo } from '../src/demo.js';
import { hasAIKeys } from '../src/ai-copy.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

function loadEnv(dir) {
  if (process.env.INVTRACK_SKIP_DOTENV === '1') return;
  // First file wins per variable: workspace .env, then current folder, then the tool's own .env.
  for (const f of [dir && path.join(dir, '.env'), path.resolve('.env'), path.join(ROOT, '.env')]) if (f && fs.existsSync(f)) dotenv.config({ path: f, quiet: true });
}

const program = new Command();
program
  .name('invtrack')
  .description('Branded PDF invoices + automatic payment reminders for freelancers and agencies')
  .version(pkg.version)
  .option('-d, --dir <path>', 'workspace folder (business.json + db.json)', process.env.INVTRACK_DIR || './invoices')
  .option('--date <YYYY-MM-DD>', 'pretend today is this date (testing / catch-up)')
  .option('--dry-run', 'preview: write emails to the outbox folder and change nothing')
  .option('--json', 'machine-readable output')
  .option('--simulate-outage <providers>', 'make AI providers fail (demo of the fallback), e.g. gemini,groq');

/** @returns {{ app: ReturnType<typeof createApp>, o: any }} */
function ctx(cmd) {
  const o = cmd.optsWithGlobals();
  loadEnv(path.resolve(o.dir));
  if (o.date && !isIsoDate(o.date)) throw new Error(`--date must be YYYY-MM-DD`);
  const app = createApp({
    dir: o.dir,
    env: process.env,
    dryRun: Boolean(o.dryRun),
    today: o.date,
    simulateOutage: o.simulateOutage ? String(o.simulateOutage).split(',') : [],
    log: (m) => console.error(m),
  });
  return { app, o };
}

const out = (o, data, text) => console.log(o.json ? JSON.stringify(data, null, 2) : typeof text === 'function' ? text() : text);
const collect = (v, prev) => [...(prev || []), v];

function table(rows, cols) {
  const w = cols.map((c) => Math.max(c.length, ...rows.map((r) => String(r[c] ?? '').length)));
  const line = (r) => cols.map((c, i) => (/^(total|balance|paid|outstanding)$/i.test(c) ? String(r[c] ?? '').padStart(w[i]) : String(r[c] ?? '').padEnd(w[i]))).join('  ');
  return [line(Object.fromEntries(cols.map((c) => [c, c.toUpperCase()]))), ...rows.map(line)].join('\n');
}

function invoiceRows(list) {
  return list.map(({ invoice, client, state }) => ({
    number: invoice.number,
    client: client?.company || client?.name || '?',
    issued: invoice.issueDate,
    due: invoice.dueDate,
    status: state.status === 'overdue' ? `overdue ${state.daysOverdue}d` : state.status + (invoice.remindersPaused ? ' (paused)' : ''),
    total: formatMoney(state.total + state.fees, invoice.currency),
    balance: formatMoney(state.balance, invoice.currency),
    reminders: (invoice.reminders || []).filter((r) => r.status === 'sent').length,
  }));
}

function printRun(r) {
  const lines = [`Daily run for ${r.date}${r.dryRun ? ' (DRY RUN - nothing saved, emails in outbox/)' : ''}`];
  for (const x of r.recurring) lines.push(`  + recurring invoice ${x.invoice} (${x.issueDate})${x.autoSend ? (x.sent ? ' emailed' : x.error ? ` NOT emailed: ${x.error}` : '') : ''}`);
  for (const f of r.feesAdded) lines.push(`  + late fee on ${f.invoice}: ${formatMoney(f.amount, f.currency)}`);
  for (const s of r.sent) lines.push(`  > ${s.step.padEnd(8)} ${s.invoice}  ${s.client} <${s.to}>  ${s.balance}${s.daysOverdue ? `, ${s.daysOverdue}d late` : ''}${s.ai ? `  [AI: ${s.ai}]` : ''}\n      "${s.subject}"${s.file ? `\n      ${s.file}` : ''}`);
  for (const f of r.failed) lines.push(`  ! FAILED ${f.invoice} ${f.step}: ${f.error}`);
  if (r.skipped.length) lines.push(`  skipped: ${r.skipped.map((s) => `${s.invoice} (${s.reason})`).join(', ')}`);
  lines.push(`Sent ${r.sent.length}, failed ${r.failed.length}, skipped ${r.skipped.length}.`);
  return lines.join('\n');
}

// ---------------- init / config ----------------

program
  .command('init')
  .description('create a workspace with business.json (your brand) and db.json')
  .option('--name <name>', 'business name')
  .option('--email <email>', 'billing email shown on invoices')
  .option('--currency <code>', 'default currency', 'USD')
  .option('--timezone <tz>', 'IANA timezone for "today"', Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC')
  .option('--brand-color <hex>', 'brand colour, e.g. #4F46E5')
  .option('--logo <file>', 'PNG/JPG logo path (relative to the workspace or absolute)')
  .option('--language <code>', 'en | es | fr | de', 'en')
  .option('--force', 'overwrite an existing workspace')
  .action((opts, cmd) => {
    const o = cmd.optsWithGlobals();
    const store = createStore(o.dir);
    if (store.exists() && !opts.force) throw new Error(`Workspace already exists at ${store.dir} (use --force to reset it)`);
    const business = Object.fromEntries(
      Object.entries({ name: opts.name, email: opts.email, currency: opts.currency?.toUpperCase(), timezone: opts.timezone, brandColor: opts.brandColor, logo: opts.logo, language: opts.language }).filter(([, v]) => v),
    );
    store.init({ business, force: opts.force });
    console.log(`Workspace ready: ${store.dir}\nNext: edit ${store.paths.business} (address, tax ID, payment instructions, logo, reminder schedule),\nthen "invtrack client add" and "invtrack invoice create". Run "invtrack doctor" to check email.`);
  });

const config = program.command('config').description('show or change business.json settings');
config.command('show').action((_o, cmd) => {
  const { app } = ctx(cmd);
  console.log(JSON.stringify(app.business(), null, 2));
});
config
  .command('set <key> <value>')
  .description('set a value by dot path, e.g. reminders.ai true, lateFee.enabled true, brandColor "#0F766E"')
  .action((key, value, _o, cmd) => {
    const { app } = ctx(cmd);
    const b = app.business();
    let v;
    try {
      v = JSON.parse(value);
    } catch {
      v = value;
    }
    const parts = key.split('.');
    let cur = b;
    for (const p of parts.slice(0, -1)) cur = cur[p] ??= {};
    cur[parts.at(-1)] = v;
    app.store.saveBusiness(b);
    console.log(`${key} = ${JSON.stringify(v)}`);
  });

// ---------------- clients ----------------

const client = program.command('client').description('manage clients');
client
  .command('add')
  .requiredOption('--name <name>', 'contact name (used in greetings)')
  .option('--company <company>')
  .option('--email <email>')
  .option('--cc <emails>', 'comma-separated CC addresses (e.g. accounts payable)')
  .option('--address <line>', 'address line (repeatable)', collect)
  .option('--tax-id <id>')
  .option('--currency <code>')
  .option('--language <code>', 'en | es | fr | de')
  .option('--terms <days>', 'payment terms in days for this client')
  .option('--notes <text>', 'private notes (also used to personalise AI reminders)')
  .option('--no-reminders', 'never send automatic reminders to this client')
  .action((opts, cmd) => {
    const { app, o } = ctx(cmd);
    const c = app.addClient(opts);
    out(o, c, `Client added: ${c.company || c.name} <${c.email || 'no email'}> (${c.id})`);
  });
client.command('list').action((_opts, cmd) => {
  const { app, o } = ctx(cmd);
  const cs = app.store.load().clients;
  out(o, cs, () => (cs.length ? table(cs.map((c) => ({ id: c.id, name: c.name, company: c.company, email: c.email, currency: c.currency, lang: c.language, reminders: c.reminders === false ? 'off' : 'on' })), ['id', 'name', 'company', 'email', 'currency', 'lang', 'reminders']) : 'No clients yet.'));
});
client
  .command('update <ref>')
  .description('update a client (ref = id, email or name)')
  .option('--name <name>')
  .option('--company <company>')
  .option('--email <email>')
  .option('--cc <emails>')
  .option('--currency <code>')
  .option('--language <code>')
  .option('--terms <days>')
  .option('--notes <text>')
  .addOption(new Option('--reminders <on|off>').choices(['on', 'off']))
  .action((ref, opts, cmd) => {
    const { app, o } = ctx(cmd);
    const { reminders, ...rest } = opts;
    const c = app.updateClient(ref, { ...rest, ...(reminders ? { reminders: reminders === 'on' } : {}) });
    out(o, c, `Updated ${c.company || c.name}`);
  });

// ---------------- invoices ----------------

const invoice = program.command('invoice').alias('inv').description('create, send and track invoices');
invoice
  .command('create')
  .description('create an invoice. Items: --item "Description:qty:price[:taxRate]" (repeatable) or --items file.json')
  .requiredOption('-c, --client <ref>', 'client id, email or name')
  .option('-i, --item <spec>', 'line item "Description:qty:price[:taxRate]"', collect)
  .option('--items <file>', 'JSON file with [{description, quantity, unitPrice, taxRate}]')
  .option('--currency <code>')
  .option('--issue <date>', 'issue date (default today)')
  .option('--due <date>', 'due date (default issue + terms)')
  .option('--terms <days>', 'payment terms in days')
  .option('--tax <rate>', 'default tax rate % for lines without one')
  .option('--discount <value>', '"10%" or a fixed amount like 50')
  .option('--notes <text>')
  .option('--po <number>', 'client PO number')
  .option('--pay-url <url>', 'payment link for this invoice (Stripe/PayPal link)')
  .option('--number <number>', 'custom invoice number')
  .option('--send', 'email it right away')
  .option('--mark-sent', 'mark as sent without emailing (you sent it yourself)')
  .action(async (opts, cmd) => {
    const { app, o } = ctx(cmd);
    const items = [...(opts.items ? JSON.parse(fs.readFileSync(opts.items, 'utf8')) : []), ...(opts.item || []).map(parseItemSpec)];
    const inv = app.createInvoice({
      client: opts.client, items, currency: opts.currency, issueDate: opts.issue, dueDate: opts.due,
      termsDays: opts.terms !== undefined ? Number(opts.terms) : undefined, taxRate: opts.tax !== undefined ? Number(opts.tax) : undefined,
      discount: opts.discount, notes: opts.notes, poNumber: opts.po, paymentUrl: opts.payUrl, number: opts.number, markSent: opts.markSent,
    });
    const pdf = await app.writePdf(inv.id);
    let sent;
    if (opts.send) sent = await app.sendInvoice(inv.id);
    const st = app.getInvoice(inv.id).state;
    out(o, { invoice: inv, pdf: pdf.file, sent }, `Invoice ${inv.number} created: ${formatMoney(st.total, inv.currency)} due ${inv.dueDate}\nPDF: ${pdf.file}${sent ? `\nEmailed to ${sent.to}${sent.file ? ` (preview: ${sent.file})` : ''}` : opts.markSent ? '' : `\nDraft - send it with: invtrack invoice send ${inv.number}`}`);
  });
invoice
  .command('list')
  .addOption(new Option('-s, --status <status>').choices(['all', 'open', 'overdue', 'partial', 'sent', 'paid', 'draft', 'void']).default('all'))
  .option('-c, --client <ref>')
  .action((opts, cmd) => {
    const { app, o } = ctx(cmd);
    const list = app.listInvoices(opts);
    out(o, list.map(({ invoice, state }) => ({ ...invoice, state: { status: state.status, total: state.total, balance: state.balance, daysOverdue: state.daysOverdue } })), () => (list.length ? table(invoiceRows(list), ['number', 'client', 'issued', 'due', 'status', 'total', 'balance', 'reminders']) : 'No invoices match.'));
  });
invoice.command('show <ref>').action((ref, _opts, cmd) => {
  const { app, o } = ctx(cmd);
  const { invoice: inv, client: c, state } = app.getInvoice(ref);
  const m = (v) => formatMoney(v, inv.currency);
  out(o, { invoice: inv, state }, () =>
    [
      `${inv.number}  ${state.status.toUpperCase()}${state.overdue ? ` (${state.daysOverdue} days)` : ''}${inv.remindersPaused ? '  [reminders paused]' : ''}`,
      `Client: ${c?.company || c?.name} <${c?.email}>`,
      `Issued ${inv.issueDate}, due ${inv.dueDate}`,
      ...state.lines.map((l) => `  ${l.description}  ${l.quantity} x ${m(l.unitPrice)} = ${m(l.amount)}${l.taxRate ? ` (+${l.taxRate}%)` : ''}`),
      `Subtotal ${m(state.subtotal)}${state.discount ? `, discount -${m(state.discount)}` : ''}, tax ${m(state.tax)}, total ${m(state.total)}${state.fees ? `, fees ${m(state.fees)}` : ''}`,
      `Paid ${m(state.paid)}, balance ${m(state.balance)}`,
      'History:',
      ...inv.history.map((h) => `  ${h.at.slice(0, 16).replace('T', ' ')}  ${h.event}${h.detail ? `: ${h.detail}` : ''}`),
    ].join('\n'),
  );
});
invoice
  .command('pdf <ref>')
  .option('-o, --out <file>', 'output path (default <workspace>/pdf/<number>.pdf)')
  .action(async (ref, opts, cmd) => {
    const { app, o } = ctx(cmd);
    const r = await app.writePdf(ref, opts.out);
    out(o, { file: r.file, bytes: r.bytes }, `PDF written: ${r.file} (${Math.round(r.bytes / 1024)} KB)`);
  });
invoice
  .command('send <ref>')
  .option('--resend', 'send again even if already sent')
  .action(async (ref, opts, cmd) => {
    const { app, o } = ctx(cmd);
    const r = await app.sendInvoice(ref, opts);
    out(o, r, `${r.invoice} emailed to ${r.to}${r.file ? ` (preview: ${r.file})` : ''}`);
  });
invoice
  .command('pay <ref>')
  .description('record a payment (default: the full balance). Sends a thank-you receipt when enabled.')
  .option('-a, --amount <amount>')
  .option('--paid-on <date>', 'payment date (default today)')
  .option('--method <method>', 'bank transfer, card, PayPal...')
  .option('--reference <ref>', 'transaction reference (prevents double entry)')
  .option('--no-thanks', 'do not email a receipt')
  .action(async (ref, opts, cmd) => {
    const { app, o } = ctx(cmd);
    const r = await app.recordPayment(ref, { amount: opts.amount, date: opts.paidOn, method: opts.method, reference: opts.reference }, { thank: opts.thanks });
    if (r.duplicate) return out(o, r, `Payment with reference ${opts.reference} already recorded on ${r.invoice.number}.`);
    out(o, { invoice: r.invoice.number, payment: r.payment, fullyPaid: r.fullyPaid, balance: r.balance, thanks: r.thanks }, `Recorded ${formatMoney(r.payment.amount, r.invoice.currency)} on ${r.invoice.number}. ${r.fullyPaid ? 'Paid in full - reminders stop.' : `Balance ${formatMoney(r.balance, r.invoice.currency)}.`}${r.overpaid ? ` Overpaid by ${formatMoney(r.overpaid, r.invoice.currency)}.` : ''}${r.thanks ? (r.thanks.sent ? ' Thank-you email sent.' : ` Thank-you email failed: ${r.thanks.error}`) : ''}`);
  });
for (const [name, desc] of [['void', 'cancel an invoice (no payments allowed)'], ['pause', 'stop reminders for this invoice'], ['resume', 'resume reminders'], ['mark-sent', 'mark as sent without emailing']]) {
  invoice.command(`${name} <ref>`).description(desc).action((ref, _opts, cmd) => {
    const { app } = ctx(cmd);
    const inv = app.setInvoiceFlag(ref, name);
    console.log(`${inv.number}: ${name} done`);
  });
}

// ---------------- reminders / daily run ----------------

program
  .command('remind')
  .description('send the reminders that are due today (late fees are applied first)')
  .option('-i, --invoice <ref>', 'only this invoice')
  .option('--force', 'with --invoice: send a reminder now even if none is scheduled')
  .action(async (opts, cmd) => {
    const { app, o } = ctx(cmd);
    if (opts.force && !opts.invoice) throw new Error('--force needs --invoice');
    const r = await app.runReminders({ only: opts.invoice, force: opts.force });
    out(o, r, printRun({ date: app.today(), dryRun: app.dryRun, recurring: [], ...r }));
  });
program
  .command('run')
  .description('the daily job: recurring invoices, late fees, reminders (schedule it with cron / Task Scheduler)')
  .action(async (_opts, cmd) => {
    const { app, o } = ctx(cmd);
    const r = await app.runDaily();
    out(o, r, printRun(r));
    if (r.failed.length) process.exitCode = 2;
  });

// ---------------- recurring ----------------

const recurring = program.command('recurring').description('retainers and subscriptions billed automatically');
recurring
  .command('add')
  .requiredOption('-c, --client <ref>')
  .requiredOption('-i, --item <spec>', 'line item "Description:qty:price[:taxRate]"', collect)
  .addOption(new Option('--interval <interval>').choices(['weekly', 'monthly', 'quarterly', 'yearly']).default('monthly'))
  .option('--start <date>', 'first invoice date (default today)')
  .option('--end <date>', 'last possible invoice date')
  .option('--terms <days>')
  .option('--tax <rate>')
  .option('--notes <text>')
  .option('--auto-send', 'email each invoice automatically when created')
  .action((opts, cmd) => {
    const { app, o } = ctx(cmd);
    const r = app.addRecurring({ client: opts.client, items: opts.item.map(parseItemSpec), interval: opts.interval, start: opts.start, end: opts.end, termsDays: opts.terms !== undefined ? Number(opts.terms) : undefined, taxRate: opts.tax !== undefined ? Number(opts.tax) : undefined, notes: opts.notes, autoSend: opts.autoSend });
    out(o, r, `Recurring plan ${r.id}: ${r.interval}, first invoice ${r.nextDate}${r.autoSend ? ', emailed automatically' : ''}. Created by "invtrack run".`);
  });
recurring.command('list').action((_opts, cmd) => {
  const { app, o } = ctx(cmd);
  const db = app.store.load();
  const rows = db.recurring.map((r) => ({ id: r.id, client: db.clients.find((c) => c.id === r.clientId)?.company || '?', interval: r.interval, next: r.nextDate, active: r.active ? 'yes' : 'no', autoSend: r.autoSend ? 'yes' : 'no', last: r.lastInvoice || '' }));
  out(o, db.recurring, () => (rows.length ? table(rows, ['id', 'client', 'interval', 'next', 'active', 'autoSend', 'last']) : 'No recurring plans.'));
});
recurring.command('stop <id>').action((id, _opts, cmd) => {
  const { app } = ctx(cmd);
  app.stopRecurring(id);
  console.log(`Recurring plan ${id} stopped.`);
});

// ---------------- reports ----------------

program
  .command('report')
  .description('accounts receivable: outstanding, overdue, aging buckets, client payment habits')
  .option('--csv <file>', 'also export every invoice to CSV (Excel / accountant)')
  .action((opts, cmd) => {
    const { app, o } = ctx(cmd);
    const r = app.report();
    if (opts.csv) fs.writeFileSync(opts.csv, app.csv());
    out(o, r, formatAging(r, app.business().locale) + (opts.csv ? `\n\nCSV written: ${path.resolve(opts.csv)}` : ''));
  });
program
  .command('statement <client>')
  .description('PDF statement of all open invoices for one client')
  .option('-o, --out <file>')
  .option('--send', 'email it to the client')
  .action(async (ref, opts, cmd) => {
    const { app, o } = ctx(cmd);
    const r = await app.statement(ref, opts);
    out(o, r, `Statement: ${r.file}\n${r.invoices} open invoice(s), total ${r.total}${r.email ? `\nEmailed${r.email.file ? ` (preview: ${r.email.file})` : ''}` : ''}`);
  });
program
  .command('import <csv>')
  .description('import open invoices from another tool (columns: number, client_name, client_email, issue_date, due_date, amount, currency, paid, description)')
  .action((file, _opts, cmd) => {
    const { app, o } = ctx(cmd);
    const r = app.importCsv(fs.readFileSync(file, 'utf8'));
    out(o, r, `Imported ${r.created.length} invoice(s)${r.skipped.length ? `; skipped ${r.skipped.length}: ${r.skipped.map((s) => `${s.number || '?'} (${s.error})`).join(', ')}` : ''}`);
  });

// ---------------- server / doctor / demo ----------------

program
  .command('serve')
  .description('HTTP API + payment webhooks + built-in daily scheduler')
  .option('-p, --port <port>', 'port', process.env.PORT || '3000')
  .option('--no-schedule', 'do not run the daily job automatically')
  .option('--run-hour <hour>', 'hour of day (business timezone) for the daily job', process.env.RUN_HOUR || '9')
  .action((opts, cmd) => {
    const { app } = ctx(cmd);
    app.business();
    const server = createServer(app, { env: process.env });
    const http = server.listen(Number(opts.port), () => {
      console.log(`invtrack API on http://localhost:${http.address().port}  (workspace ${app.store.dir})`);
      console.log(`  webhooks: POST /webhooks/payment (HMAC) and /webhooks/stripe   API: /api/* ${process.env.API_TOKEN ? '(bearer token)' : '(localhost only - set API_TOKEN)'}`);
    });
    if (opts.schedule) {
      startScheduler(app, { hour: Number(opts.runHour) });
      console.log(`  daily job at ${opts.runHour}:00 ${app.business().timezone}`);
    }
  });

program
  .command('doctor')
  .description('check the workspace, branding, email and AI setup')
  .option('--ping', 'call every configured AI model once')
  .action(async (opts, cmd) => {
    const { app, o } = ctx(cmd);
    const checks = [];
    const add = (ok, name, detail) => checks.push({ ok, name, detail });
    let b;
    try {
      b = app.business();
      add(true, 'workspace', app.store.dir);
    } catch (e) {
      add(false, 'workspace', /** @type {Error} */ (e).message);
    }
    if (b) {
      add(b.name !== 'Your Studio', 'business name', b.name);
      add(!/example\.com$/.test(b.email), 'billing email', b.email);
      add(Boolean(b.paymentInstructions && !/XX00/.test(b.paymentInstructions)) || Boolean(b.paymentLink), 'payment details', b.paymentLink ? `link: ${b.paymentLink}` : 'bank instructions');
      const logo = b.logo ? path.resolve(app.store.dir, b.logo) : '';
      add(!b.logo || fs.existsSync(logo), 'logo', b.logo ? logo : 'none (business name is used as the header)');
      try {
        todayIn(b.timezone);
        add(true, 'timezone', `${b.timezone} (today ${app.today()})`);
      } catch {
        add(false, 'timezone', `invalid: ${b.timezone}`);
      }
      add(true, 'reminders', b.reminders.enabled ? b.reminders.schedule.map((s) => `${s.key}(${s.tone})`).join(' ') : 'DISABLED');
    }
    const smtp = Boolean(process.env.SMTP_HOST);
    if (smtp) {
      const v = await createAppMailerVerify(app);
      add(v.ok, 'smtp', v.ok ? `${process.env.SMTP_HOST} login ok` : v.error);
    } else add(false, 'smtp', process.env.EMAIL_TRANSPORT === 'outbox' ? 'outbox mode (emails saved as .eml, not sent)' : 'SMTP_HOST not set - only --dry-run works');
    add(Boolean(process.env.PAYMENT_WEBHOOK_SECRET || process.env.STRIPE_WEBHOOK_SECRET), 'payment webhooks', [process.env.PAYMENT_WEBHOOK_SECRET && 'generic', process.env.STRIPE_WEBHOOK_SECRET && 'stripe'].filter(Boolean).join(', ') || 'none (record payments with "invoice pay")');
    if (b?.reminders?.ai) {
      const ai = app.getAI();
      add(Boolean(ai), 'AI reminders', ai ? 'enabled, multi-model fallback' : 'enabled but no AI key set - templates are used');
      if (ai && opts.ping) {
        for (const t of ai.status().filter((s) => s.state !== 'disabled')) {
          const t0 = Date.now();
          try {
            await ai.generate({ only: t.id, messages: [{ role: 'user', content: 'Reply with OK' }], maxTokens: 1024 });
            add(true, `  ${t.id}`, `${Date.now() - t0} ms`);
          } catch (e) {
            add(false, `  ${t.id}`, /** @type {any} */ (e).kind || /** @type {Error} */ (e).message);
          }
        }
      }
    } else add(true, 'AI reminders', hasAIKeys(process.env) ? 'off (keys present: "invtrack config set reminders.ai true")' : 'off (templates)');
    out(o, checks, checks.map((c) => `${c.ok ? 'OK  ' : 'WARN'} ${c.name.padEnd(18)} ${c.detail ?? ''}`).join('\n'));
  });

async function createAppMailerVerify(app) {
  try {
    return await app.getMailer().verify();
  } catch (e) {
    return { ok: false, error: /** @type {Error} */ (e).message };
  }
}

program
  .command('demo')
  .description('build a demo workspace (fictional studio + clients), run the daily job into the outbox and render every PDF')
  .action(async (_opts, cmd) => {
    const o = cmd.optsWithGlobals();
    const dir = o.dir === './invoices' && !process.env.INVTRACK_DIR ? './demo-workspace' : o.dir;
    loadEnv(path.resolve(dir));
    const today = o.date || todayIn('America/Los_Angeles');
    const { app, run, pdfs, statement } = await seedDemo({ dir, today, env: process.env, log: (m) => console.error(m) });
    console.log(printRun(run));
    console.log(`\n${formatAging(app.report(), 'en-US')}`);
    console.log(`\nPDFs (${pdfs.length}): ${app.store.paths.pdf}\nStatement: ${statement.file}\nEmails (.eml, open in Outlook/Thunderbird): ${app.store.paths.outbox}`);
    console.log(`\nTry next:\n  invtrack --dir ${dir} invoice list\n  invtrack --dir ${dir} run            (same day again: nothing is sent twice)\n  invtrack --dir ${dir} --date ${addDaysSafe(today, 7)} run --dry-run   (preview next week)`);
  });

function addDaysSafe(d, n) {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}

program.parseAsync(process.argv).catch((e) => {
  console.error(`Error: ${e.message}`);
  process.exitCode = 1;
});
