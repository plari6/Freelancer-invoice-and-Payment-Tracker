# Freelancer Invoice & Payment Tracker (`invtrack`)

Generates **branded PDF invoices** and **emails automatic, escalating payment reminders** to late clients until they pay. When a payment comes in (from the CLI, Stripe or a signed webhook), the reminders stop and the client gets a thank-you receipt.

Node.js CLI + Express API. Built with PDFKit and Nodemailer.

**Stack:** JavaScript (Node 20+ ESM). The project card names Express, PDFKit and Nodemailer, and this is a single-developer CLI plus a small server, so plain ESM with JSDoc keeps the moving parts to a minimum.

## What it does

| | |
|---|---|
| **Branded PDF invoices** | Your logo, brand colour, address and tax ID. Tables that run onto extra pages, a discount, several tax rates, fees and part-payments. A **Pay online** link with a QR code, and a PAID / OVERDUE / VOID stamp. Labels in English, Spanish, French and German. Custom TTF fonts for any script. |
| **Automatic reminders** | A schedule tied to the due date: friendly 3 days before, on the due day, then polite (+3), firm (+7, +14) and a final notice (+30). Each reminder **threads under the original invoice email** and attaches the latest PDF. |
| **Never spammy** | One email per invoice per run. A missed week never fires off a burst of reminders. A reminder step is never sent twice, even after a crash. You can set a minimum gap between emails, skip weekends and cap how many go out per run. You can pause one invoice or turn reminders off for a client. |
| **Payments** | Record part or full payments. A reference ID stops the same payment being counted twice. Payment webhooks (Stripe Checkout / Payment Links, or PayPal, Wise and bank transfers via Zapier, Make or n8n, signed with HMAC) mark invoices paid automatically. A thank-you receipt goes out with any remaining balance. |
| **Late fees (optional)** | A percentage or fixed fee, with grace days, charged once or monthly up to a cap. Fees are never compounded, never added twice, and each one is announced in the reminder. |
| **Retainers** | Recurring invoices weekly, monthly, quarterly or yearly. Billing dates stay on the right day (Jan 31 → Feb 28 → Mar 31), missed periods are caught up, and invoices can be emailed automatically. |
| **Cash-flow visibility** | An accounts-receivable aging report (current / 1-30 / 31-60 / 61-90 / 90+), amounts due in the next 30 days, collected this month, and each client's payment habits. CSV export for your accountant. PDF statements of account. |
| **AI-written reminders (optional)** | Personalised wording that takes the client's history and tone into account, run through a multi-model fallback chain. The AI only writes the wording: amounts, the invoice number and links stay under the code's control, and any output that changes them is rejected. If no AI model works, the built-in templates are used. |
| **Safe to try** | `--dry-run` saves every email as an `.eml` file in `outbox/` and changes nothing. `--date` lets you pretend it is another day to preview future reminders. |

## Quick start

```bash
npm install
node bin/invtrack.js demo                    # fictional studio + 5 clients -> PDFs, .eml emails, AR report
node bin/invtrack.js --dir ./demo-workspace invoice list
```

Your own workspace (run `npm link` once so `invtrack` works from any folder, or use `node bin/invtrack.js`):

```bash
invtrack init --name "Pixel & Co" --email billing@pixel.co --currency EUR --timezone Europe/Berlin --brand-color "#0F766E" --logo logo.png
# edit invoices/business.json: address, tax ID, bank details, payment link, reminder schedule
cp .env.example .env                          # SMTP settings
invtrack doctor                           # checks branding, SMTP login, webhooks, AI

invtrack client add --name "Jonas Becker" --company "Kestrel GmbH" --email jonas@kestrel.de --currency EUR --language de
invtrack invoice create -c jonas@kestrel.de -i "Webflow development:32:95" -i "Hosting (quarter):1:240" --tax 19 --discount 5% --send
invtrack run --dry-run                    # preview today's reminders
invtrack run                              # send them (schedule this daily)
invtrack invoice pay INV-2026-0001 --amount 1500 --method SEPA --reference SEPA-991
invtrack report --csv ar.csv
```

## Commands

| Command | Purpose |
|---|---|
| `init` | Create a workspace (`business.json` holds your brand, `db.json` holds the data) |
| `config show` / `config set <path> <value>` | e.g. `config set lateFee.enabled true`, `config set reminders.ai true` |
| `client add / list / update` | Contacts: CC addresses (accounts payable), language, currency, terms, `--reminders off` |
| `invoice create` | `-i "Desc:qty:price[:tax%]"` (repeatable) or `--items file.json`, plus `--discount 10%`, `--po`, `--pay-url`, `--send`, `--mark-sent` |
| `invoice list / show / pdf / send` | `list --status open\|overdue\|paid\|draft` |
| `invoice pay <ref>` | Record a payment (defaults to the full balance) and email a receipt |
| `invoice void / pause / resume / mark-sent` | |
| `remind [--invoice X --force]` | Reminders only. `--force` sends a manual nudge now |
| `run` | The daily job: recurring invoices, then late fees, then reminders |
| `recurring add / list / stop` | Retainers (`--interval monthly --auto-send`) |
| `report [--csv f]` | Aging and cash-flow report |
| `statement <client> [--send]` | PDF of all open invoices for one client |
| `import <csv>` | Bring in open invoices from another tool (columns: number, client_name, client_email, issue_date, due_date, amount, currency, paid, description; `,` or `;`, EU number formats) |
| `serve` | API, webhooks and the built-in daily scheduler |
| `doctor [--ping]` | Configuration and connectivity checks |
| `demo` | Builds a complete demo workspace |

Global options: `--dir <workspace>`, `--date YYYY-MM-DD`, `--dry-run`, `--json`, `--simulate-outage gemini,groq` (to demo the AI fallback).

## Scheduling the daily run

- **Server:** `invtrack serve` runs the job once a day at `RUN_HOUR` in the business timezone. The last run date is saved, so a restart never runs it twice.
- **cron:** `0 9 * * 1-5 cd /path && node bin/invtrack.js --dir /path/invoices run >> invtrack.log 2>&1`
- **Windows Task Scheduler:** run `node C:\path\bin\invtrack.js --dir C:\path\invoices run` every day.

`run` is safe to call many times a day. It exits with code 2 if any email failed; failed emails are retried on the next run.

## API and webhooks (`invtrack serve`)

| Route | |
|---|---|
| `GET /health` | Status, last run, AI model status |
| `POST /webhooks/stripe` | `checkout.session.completed` / `payment_intent.succeeded`. The invoice comes from `client_reference_id` or `metadata.invoice_number`. Verifies `Stripe-Signature` against `STRIPE_WEBHOOK_SECRET` |
| `POST /webhooks/payment` | Generic: `{ "invoice": "INV-2026-0001", "amount": "950.00", "currency": "USD", "reference": "...", "method": "paypal" }` with header `X-Invtrack-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, t + "." + body)>` |
| `GET /api/invoices[?status=overdue]`, `GET /api/invoices/:ref`, `GET /api/invoices/:ref/pdf` | Bearer `API_TOKEN` |
| `POST /api/invoices` (`send: true`), `POST /api/invoices/:ref/send`, `/payments`, `/pause`, `/resume`, `/void` | |
| `GET /api/clients`, `POST /api/clients`, `GET /api/reports/aging`, `GET /api/reports/invoices.csv`, `POST /api/run` | |

Webhooks are verified against the raw request body. They reject requests whose timestamp is more than 5 minutes old (replay protection), accept a comma-separated list of secrets so you can rotate them, and ignore duplicate events. An unknown invoice or a currency mismatch gets a `200` with a `skipped` reason (resending won't help), while unexpected errors get a `500` so the sender retries.

**Stripe Payment Link tip:** set `paymentLink` to `https://buy.stripe.com/xxx?client_reference_id={number}`. Every invoice then gets its own pay button and QR code, and payments are matched to the invoice automatically. Other placeholders: `{amount}`, `{amountMinor}`, `{currency}`, `{email}`.

## Email setup

Any SMTP provider works. For Gmail or Google Workspace, use `smtp.gmail.com:465` with an **App Password**. For better deliverability on a custom domain, set up SPF, DKIM and DMARC, or use Postmark, SES or Mailgun over SMTP. Temporary errors (421/45x, dropped connections) are retried with backoff. Permanent errors are logged on the invoice and retried on the next run.

## How it is built

```
bin/invtrack.js        CLI (commander)
src/money.js           integer minor units, Intl formatting, exact allocation
src/dates.js           calendar dates as strings, "today" in the business timezone
src/invoice.js         totals (discount before tax, per-rate tax), status, late fees, numbering
src/pdf.js             PDFKit invoice and statement rendering
src/email.js           branded HTML + text emails, envelope, threading
src/mailer.js          Nodemailer SMTP / outbox, retry on transient errors
src/reminders.js       pure reminder planner (all the anti-spam rules)
src/app.js             service layer: create, send, pay, run, recurring, import, statement
src/server.js          Express 5 API, HMAC/Stripe webhooks, daily scheduler
src/ai-copy.js + src/ai/   optional AI wording over the multi-model fallback router
```

Data lives in plain JSON in one folder per business. Writes are atomic, and a lock file protects the data when the server and a cron job run at the same time. Back up the folder, or keep it in a private git repo.

## Tests

```bash
npm test     # 37 tests, no network or keys needed
```

The tests cover money math, tax and discount allocation, timezones, all the reminder rules, late fees, retainers without date drift, idempotent payments, SMTP retry, dry-run (which leaves data untouched), German emails, PDF page breaks, the AI guard and fallback, webhook signatures (tampering, replay, key rotation), API auth and an end-to-end CLI run.

## Docker

```bash
docker build -t invtrack .
docker run --rm -v invtrack:/data invtrack node bin/invtrack.js init --name "Your Studio"
docker run -d -p 3000:3000 -v invtrack:/data --env-file .env invtrack
```

MIT License.
