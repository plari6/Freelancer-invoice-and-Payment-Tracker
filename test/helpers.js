import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { createStore } from '../src/store.js';

export function tmpDir(prefix = 'invtrack-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** Transport that records every message instead of sending it. `fail` can throw per call. */
export function fakeTransport({ fail } = {}) {
  const sent = [];
  let n = 0;
  return {
    sent,
    async sendMail(msg) {
      n++;
      if (fail) {
        const e = fail(n, msg);
        if (e) throw e;
      }
      sent.push(msg);
      return { messageId: `<m${n}@test>`, accepted: [msg.to] };
    },
  };
}

export function setup({ today = '2026-03-10', business = {}, env = {}, transport = fakeTransport(), dryRun = false, aiProviders } = {}) {
  const dir = tmpDir();
  createStore(dir).init({ business: { name: 'Test Studio', email: 'me@studio.test', timezone: 'UTC', reminders: { skipWeekends: false }, ...business } });
  const app = createApp({ dir, env: { INVTRACK_SKIP_DOTENV: '1', ...env }, today, transport, dryRun, aiProviders, sleep: async () => {} });
  const client = app.addClient({ name: 'Ada Lovelace', company: 'Analytical Ltd', email: 'ada@client.test' });
  return { dir, app, client, transport };
}

/** Same workspace, another "day". */
export function on(dir, today, { transport = fakeTransport(), dryRun = false, env = {}, aiProviders } = {}) {
  return { app: createApp({ dir, env: { INVTRACK_SKIP_DOTENV: '1', ...env }, today, transport, dryRun, aiProviders, sleep: async () => {} }), transport };
}
