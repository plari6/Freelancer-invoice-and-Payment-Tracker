import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './helpers.js';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'invtrack.js');
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(SMTP_|EMAIL_|GEMINI|GROQ|NVIDIA|OPENROUTER|OLLAMA|AI_|INVTRACK_|API_TOKEN)/.test(k)));
const run = (args, extra = {}) => execFileSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env: { ...cleanEnv, INVTRACK_SKIP_DOTENV: '1', ...extra } });

test('CLI: init, client, invoice, dry-run, pay, report', () => {
  const dir = tmpDir();
  const g = ['--dir', dir, '--date', '2026-03-01'];
  run(['--dir', dir, 'init', '--name', 'Pixel & Co', '--email', 'hi@pixel.test', '--currency', 'GBP', '--timezone', 'Europe/London']);
  assert.ok(fs.existsSync(path.join(dir, 'business.json')));
  run([...g, 'client', 'add', '--name', 'Grace Hopper', '--company', 'Navy Labs', '--email', 'grace@navy.test']);
  const created = JSON.parse(run([...g, '--json', 'invoice', 'create', '-c', 'grace@navy.test', '-i', 'Audit:1:1200', '-i', 'Report: final:2:150.50', '--mark-sent']));
  assert.equal(created.invoice.number, 'INV-2026-0001');
  assert.ok(fs.existsSync(created.pdf));
  const preview = run(['--dir', dir, '--date', '2026-03-20', '--dry-run', 'run']);
  assert.match(preview, /DRY RUN/);
  assert.match(preview, /late-3 +INV-2026-0001/);
  const paid = run([...g, 'invoice', 'pay', 'INV-2026-0001', '--amount', '500', '--reference', 'bacs-1', '--no-thanks']);
  assert.match(paid, /Recorded £500\.00 on INV-2026-0001\. Balance £1,001\.00/);
  const list = JSON.parse(run([...g, '--json', 'invoice', 'list', '--status', 'open']));
  assert.equal(list.length, 1);
  const report = run(['--dir', dir, '--date', '2026-03-20', 'report', '--csv', path.join(dir, 'ar.csv')]);
  assert.match(report, /GBP: outstanding £1,001\.00/);
  assert.match(fs.readFileSync(path.join(dir, 'ar.csv'), 'utf8'), /INV-2026-0001,Navy Labs/);
  assert.throws(() => run([...g, 'invoice', 'send', 'INV-2026-0001', '--resend']), /Email is not configured/);
});

test('CLI: demo builds a full workspace and a second run sends nothing', () => {
  const dir = tmpDir();
  const out = run(['--dir', dir, '--date', '2026-11-30', 'demo']);
  assert.match(out, /Sent 5, failed 0/);
  assert.equal(fs.readdirSync(path.join(dir, 'pdf')).filter((f) => f.endsWith('.pdf')).length, 9);
  assert.equal(fs.readdirSync(path.join(dir, 'outbox')).length, 6);
  // The demo writes EMAIL_TRANSPORT=outbox into the workspace .env; dotenv is enabled here on purpose.
  const again = execFileSync(process.execPath, [BIN, '--dir', dir, '--date', '2026-11-30', 'run'], { encoding: 'utf8', env: cleanEnv });
  assert.match(again, /Sent 0, failed 0/);
});
