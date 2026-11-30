// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * A workspace is one folder per freelancer / brand:
 *   business.json  brand, payment details, reminder schedule (edit by hand)
 *   db.json        clients, invoices, payments, reminder log (managed by the tool)
 *   pdf/           generated invoices      outbox/  emails written in dry-run mode
 * JSON keeps it portable (Dropbox, git, a USB stick) and readable by the client's accountant.
 */

export const DEFAULT_BUSINESS = {
  name: 'Your Studio',
  legalName: '',
  email: 'billing@example.com',
  phone: '',
  website: '',
  address: ['123 Main Street', 'City, Country'],
  taxId: '',
  logo: '',
  brandColor: '#4F46E5',
  accentColor: '#111827',
  currency: 'USD',
  locale: 'en-US',
  language: 'en',
  timezone: 'UTC',
  invoiceNumberPattern: 'INV-{YYYY}-{SEQ:4}',
  paymentTermsDays: 14,
  defaultTaxRate: 0,
  taxLabel: 'Tax',
  paymentInstructions: 'Bank transfer: Your Bank, IBAN XX00 0000 0000 0000, BIC XXXXXX. Please use the invoice number as the reference.',
  paymentLink: '',
  footer: 'Thank you for your business!',
  notes: '',
  mail: { fromName: '', fromEmail: '', replyTo: '', bccOwner: false },
  reminders: {
    enabled: true,
    schedule: [
      { key: 'pre-3', offsetDays: -3, tone: 'friendly' },
      { key: 'due', offsetDays: 0, tone: 'friendly' },
      { key: 'late-3', offsetDays: 3, tone: 'polite' },
      { key: 'late-7', offsetDays: 7, tone: 'firm' },
      { key: 'late-14', offsetDays: 14, tone: 'firm' },
      { key: 'late-30', offsetDays: 30, tone: 'final' },
    ],
    minGapDays: 2,
    skipWeekends: true,
    maxPerRun: 50,
    attachPdf: true,
    thankYou: true,
    ai: false,
  },
  lateFee: { enabled: false, autoApply: false, type: 'percent', value: 1.5, graceDays: 7, recurring: 'monthly', maxCount: 6, label: 'Late payment fee' },
};

const EMPTY_DB = () => ({ version: 1, clients: [], invoices: [], recurring: [], sequences: {}, events: {}, meta: {} });

export function newId(prefix) {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

function deepMerge(base, over) {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return over === undefined ? base : over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) out[k] = k in base && v !== null && typeof v === 'object' && !Array.isArray(v) ? deepMerge(base[k], v) : v;
  return out;
}

function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function createStore(dir) {
  const root = path.resolve(dir);
  const paths = {
    root,
    business: path.join(root, 'business.json'),
    db: path.join(root, 'db.json'),
    pdf: path.join(root, 'pdf'),
    outbox: path.join(root, 'outbox'),
    lock: path.join(root, '.lock'),
  };

  const exists = () => fs.existsSync(paths.business);

  function init({ business = {}, force = false } = {}) {
    fs.mkdirSync(root, { recursive: true });
    for (const d of [paths.pdf, paths.outbox]) fs.mkdirSync(d, { recursive: true });
    if (!fs.existsSync(paths.business) || force) writeAtomic(paths.business, JSON.stringify(deepMerge(DEFAULT_BUSINESS, business), null, 2) + '\n');
    if (!fs.existsSync(paths.db) || force) writeAtomic(paths.db, JSON.stringify(EMPTY_DB(), null, 2) + '\n');
    return paths;
  }

  function requireInit() {
    if (!exists()) throw new Error(`No workspace at ${root}. Run "invtrack init --dir ${dir}" first.`);
  }

  function business() {
    requireInit();
    const b = deepMerge(DEFAULT_BUSINESS, JSON.parse(fs.readFileSync(paths.business, 'utf8')));
    // A schedule given in business.json replaces the default one entirely.
    return b;
  }

  function saveBusiness(b) {
    writeAtomic(paths.business, JSON.stringify(b, null, 2) + '\n');
  }

  function load() {
    requireInit();
    if (!fs.existsSync(paths.db)) return EMPTY_DB();
    return { ...EMPTY_DB(), ...JSON.parse(fs.readFileSync(paths.db, 'utf8')) };
  }

  function save(db) {
    writeAtomic(paths.db, JSON.stringify(db, null, 2) + '\n');
  }

  /** Cross-process lock (server + cron job may overlap). Stale locks (>60 s) are broken. */
  function lock() {
    const deadline = Date.now() + 15_000;
    for (;;) {
      try {
        fs.mkdirSync(paths.lock);
        return () => fs.rmSync(paths.lock, { recursive: true, force: true });
      } catch (e) {
        if (/** @type {any} */ (e).code !== 'EEXIST') throw e;
        try {
          if (Date.now() - fs.statSync(paths.lock).mtimeMs > 60_000) fs.rmSync(paths.lock, { recursive: true, force: true });
        } catch {}
        if (Date.now() > deadline) throw new Error(`Workspace is locked (${paths.lock}). Delete it if no other invtrack process is running.`);
        sleepSync(50);
      }
    }
  }

  /** Read-modify-write under the lock. `fn` may mutate db and return a value. Keep it synchronous. */
  function update(fn) {
    const release = lock();
    try {
      const db = load();
      const result = fn(db);
      if (result instanceof Promise) throw new Error('store.update callback must be synchronous');
      save(db);
      return result;
    } finally {
      release();
    }
  }

  return { dir: root, paths, exists, init, business, saveBusiness, load, save, update };
}

// ---------- lookups ----------

export function findClient(db, ref) {
  if (!ref) return undefined;
  const r = String(ref).trim().toLowerCase();
  return (
    db.clients.find((c) => c.id === ref) ||
    db.clients.find((c) => c.email?.toLowerCase() === r) ||
    db.clients.find((c) => c.name?.toLowerCase() === r || c.company?.toLowerCase() === r)
  );
}

export function findInvoice(db, ref) {
  if (!ref) return undefined;
  const r = String(ref).trim().toLowerCase();
  return db.invoices.find((i) => i.id === ref || i.number.toLowerCase() === r);
}

export function requireClient(db, ref) {
  const c = findClient(db, ref);
  if (!c) throw new Error(`Client "${ref}" not found`);
  return c;
}

export function requireInvoice(db, ref) {
  const i = findInvoice(db, ref);
  if (!i) throw new Error(`Invoice "${ref}" not found`);
  return i;
}
