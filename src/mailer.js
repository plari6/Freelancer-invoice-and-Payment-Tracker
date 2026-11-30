// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';

/**
 * Mail transport:
 *  - "smtp"   real sending (Gmail/Workspace app password, Outlook, Zoho, SES, Postmark, Mailgun SMTP...)
 *  - "outbox" dry run: every email is written as an .eml file you can open in Outlook/Thunderbird
 * Transient SMTP failures (421/45x, dropped connections) are retried with backoff;
 * permanent ones (550 mailbox unknown, 535 bad login) fail immediately.
 */

const TRANSIENT_CODES = new Set(['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'ECONNRESET', 'EDNS', 'ETLS']);

export function isTransient(err) {
  const e = /** @type {any} */ (err);
  if (e?.responseCode >= 400 && e.responseCode < 500) return true;
  return TRANSIENT_CODES.has(e?.code);
}

export function smtpConfigured(env) {
  return Boolean(env.SMTP_HOST);
}

export function createMailer({ env = process.env, outboxDir, dryRun = false, transport, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), retries = 3 } = {}) {
  let mode;
  let tx;
  if (transport) {
    mode = 'custom';
    tx = transport;
  } else if (dryRun || env.EMAIL_TRANSPORT === 'outbox' || !smtpConfigured(env)) {
    mode = 'outbox';
    tx = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows' });
  } else {
    mode = 'smtp';
    const port = Number(env.SMTP_PORT || 587);
    tx = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port,
      secure: env.SMTP_SECURE ? env.SMTP_SECURE === 'true' : port === 465,
      auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
      pool: true,
      maxConnections: 2,
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 30_000,
    });
  }

  async function send(message) {
    let lastErr;
    for (let attempt = 1; attempt <= retries; attempt++) {
      try {
        const info = await tx.sendMail(message);
        const result = { messageId: info.messageId, mode, accepted: info.accepted || [message.to].flat(), rejected: info.rejected || [] };
        if (mode === 'outbox' && outboxDir) {
          fs.mkdirSync(outboxDir, { recursive: true });
          const stamp = new Date().toISOString().replace(/[:.]/g, '-');
          const slug = String(message.headers?.['X-Invtrack-Kind'] || 'email') + '-' + String(message.headers?.['X-Invoice-Number'] || '').replace(/[^\w-]/g, '');
          const file = path.join(outboxDir, `${stamp}-${slug}.eml`);
          fs.writeFileSync(file, info.message);
          return { ...result, file };
        }
        if (result.rejected.length && !result.accepted.length) throw Object.assign(new Error(`Recipient rejected: ${result.rejected.join(', ')}`), { permanent: true });
        return result;
      } catch (err) {
        lastErr = err;
        if (/** @type {any} */ (err).permanent || !isTransient(err) || attempt === retries) break;
        await sleep(1000 * 2 ** (attempt - 1));
      }
    }
    throw lastErr;
  }

  async function verify() {
    if (mode !== 'smtp') return { ok: true, mode };
    try {
      await tx.verify();
      return { ok: true, mode };
    } catch (e) {
      return { ok: false, mode, error: /** @type {Error} */ (e).message };
    }
  }

  return { mode, send, verify, close: () => tx.close?.() };
}
