// @ts-check
import fs from 'node:fs';
import { createApp } from './app.js';
import { addDays } from './dates.js';
import { createStore } from './store.js';

/**
 * Build a realistic demo workspace (fictional studio and clients) relative to `today`,
 * then run the daily job with the outbox transport so every email lands as an .eml file.
 */
export async function seedDemo({ dir, today, env = {}, log = () => {}, aiProviders } = /** @type {any} */ ({})) {
  const store = createStore(dir);
  if (store.exists()) fs.rmSync(store.paths.root, { recursive: true, force: true });
  store.init({
    business: {
      name: 'Northwind Studio',
      legalName: 'Northwind Studio LLC',
      email: 'billing@northwind.example',
      phone: '+1 555 0100',
      website: 'northwind.example',
      address: ['42 Harbor Street, Suite 5', 'Portland, OR 97201', 'United States'],
      taxId: 'EIN 00-0000000',
      brandColor: '#0F766E',
      accentColor: '#0F172A',
      currency: 'USD',
      locale: 'en-US',
      timezone: 'America/Los_Angeles',
      paymentTermsDays: 14,
      paymentInstructions: 'Bank transfer to Northwind Studio LLC - Example Bank, routing 000000000, account 000000000. Please quote the invoice number. Card payments: use the "Pay online" link.',
      paymentLink: 'https://pay.northwind.example/invoice/{number}?amount={amount}&currency={currency}',
      footer: 'Northwind Studio LLC - Thank you for your business!',
      notes: 'Payment terms: net 14 days. A late fee of 1.5% per month applies to balances more than 7 days overdue.',
      reminders: { skipWeekends: false },
      lateFee: { enabled: true, autoApply: true, type: 'percent', value: 1.5, graceDays: 7, recurring: 'monthly', maxCount: 6 },
    },
  });
  // The demo never sends real email: every CLI command run against this workspace writes .eml files.
  fs.writeFileSync(`${store.paths.root}/.env`, '# demo workspace: emails are saved to outbox/ instead of being sent\nEMAIL_TRANSPORT=outbox\n');
  const app = createApp({ dir, env: { ...env, EMAIL_TRANSPORT: 'outbox' }, today, log, aiProviders });

  const brightline = app.addClient({ name: 'Dana Whitfield', company: 'Brightline Media', email: 'dana@brightline.example', address: ['18 Market St', 'San Francisco, CA 94105'], notes: 'Long-term client, usually pays after the second reminder.' });
  const kestrel = app.addClient({ name: 'Jonas Becker', company: 'Kestrel Labs GmbH', email: 'jonas@kestrel.example', currency: 'EUR', language: 'de', address: ['Torstraße 12', '10119 Berlin', 'Germany'], taxId: 'DE000000000' });
  const juniper = app.addClient({ name: 'Priya Nair', company: 'Juniper Café', email: 'priya@juniper.example', cc: 'accounts@juniper.example' });
  const solara = app.addClient({ name: 'Lucía Ortega', company: 'Solara Viajes', email: 'lucia@solara.example', currency: 'EUR', language: 'es', address: ['Calle Mayor 7', '28013 Madrid', 'España'] });
  const harbor = app.addClient({ name: 'Marcus Lee', company: 'Harbor & Pine', email: 'marcus@harborpine.example' });

  const d = (n) => addDays(today, n);
  const mk = (input) => app.createInvoice({ markSent: true, ...input });

  mk({ client: brightline.id, issueDate: d(-29), items: [
    { description: 'Brand strategy workshop (2 days)', quantity: 2, unitPrice: 1200 },
    { description: 'Logo system & visual identity', quantity: 1, unitPrice: 2800 },
    { description: 'Social media templates', quantity: 12, unitPrice: 45 },
  ], poNumber: 'BL-PO-7781' });
  mk({ client: kestrel.id, issueDate: d(-20), taxRate: 19, items: [
    { description: 'Webflow-Entwicklung, Landingpage', quantity: 32, unitPrice: 95, unit: 'h' },
    { description: 'Hosting & Wartung (Quartal)', quantity: 1, unitPrice: 240 },
  ], discount: '5%' });
  mk({ client: juniper.id, issueDate: d(-11), items: [{ description: 'Menu redesign & print-ready files', quantity: 1, unitPrice: 950 }] });
  mk({ client: solara.id, issueDate: d(-14), items: [{ description: 'Campaña de email marketing (diseño + copy)', quantity: 1, unitPrice: 1450 }], taxRate: 21 });
  const partial = mk({ client: brightline.id, issueDate: d(-50), items: [{ description: 'Website copywriting (8 pages)', quantity: 8, unitPrice: 350 }] });
  await app.recordPayment(partial.id, { amount: 1000, date: d(-30), method: 'bank transfer', reference: 'BL-TX-1' }, { thank: false });
  const paid = mk({ client: harbor.id, issueDate: d(-40), items: [{ description: 'Product photography (half day)', quantity: 1, unitPrice: 1100 }] });
  await app.recordPayment(paid.id, { date: d(-27), method: 'card', reference: 'ch_demo_1' }, { thank: false });
  app.createInvoice({ client: harbor.id, items: [{ description: 'Packaging concepts (draft)', quantity: 3, unitPrice: 600 }] });
  app.addRecurring({ client: juniper.id, interval: 'monthly', start: today, autoSend: true, items: [{ description: 'Monthly social media retainer', quantity: 1, unitPrice: 800 }] });

  const run = await app.runDaily();
  const pdfs = [];
  for (const { invoice } of app.listInvoices()) pdfs.push((await app.writePdf(invoice.id)).file);
  const statement = await app.statement(brightline.id);
  return { app, run, pdfs, statement };
}
