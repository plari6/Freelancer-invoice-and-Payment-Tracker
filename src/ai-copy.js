// @ts-check
import { createRouterFromEnv } from './ai/index.js';

/**
 * Optional: let an LLM personalise reminder wording (client history, tone, language).
 * Money and facts stay under code control - the model only rewrites prose, and its output is
 * rejected (next model, then the built-in template) unless it:
 *   - contains the exact invoice number and the exact balance string,
 *   - mentions no other amount, no URL, no placeholders, and stays short.
 */

const LANG_NAMES = { en: 'English', es: 'Spanish', fr: 'French', de: 'German' };

export function hasAIKeys(env) {
  return Boolean(env.GEMINI_API_KEY || env.GROQ_API_KEY || env.NVIDIA_API_KEY || env.OPENROUTER_API_KEY || env.OLLAMA_BASE_URL);
}

export function createAI(env = process.env, { providers, simulate = [], log = () => {} } = {}) {
  if (!providers && !hasAIKeys(env)) return null;
  return createRouterFromEnv(env, {
    providers,
    simulate,
    onEvent: (e) => e.type === 'failure' && log(`[ai] ${e.target} ${e.kind} -> next model`),
  });
}

/** Throws (so the router tries the next model) when the copy breaks a rule. */
export function guardCopy(raw, { number, amount, fee }) {
  const cleaned = String(raw).trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '');
  const data = JSON.parse(cleaned);
  const subject = String(data.subject || '').trim();
  const body = String(data.body || '').trim();
  if (!subject || !body) throw new Error('missing subject/body');
  if (subject.length > 120 || body.length > 1400) throw new Error('too long');
  if (!`${subject} ${body}`.includes(number)) throw new Error('invoice number missing');
  const norm = (s) => s.replace(/[  ]/g, ' ');
  if (!norm(body).includes(norm(amount))) throw new Error('exact amount missing');
  if (/https?:\/\/|www\./i.test(body + subject)) throw new Error('links are added by the system');
  if (/[{}]/.test(body + subject)) throw new Error('placeholder left');
  // Any other money-looking figure is a hallucination risk.
  const allowed = [amount, fee].filter(Boolean).map(norm);
  const stripped = allowed.reduce((s, a) => s.split(a).join(' '), norm(`${subject} ${body}`));
  if (/[$€£¥]\s?\d|\d[\d.,]*\s?(?:[$€£¥]|USD|EUR|GBP|CAD|AUD)\b/.test(stripped)) throw new Error('unexpected amount');
  return { subject, body };
}

/**
 * @param {*} ai router from createAI
 * @param {{ facts: any, tone: string, client: any, business: any, history: { paidLateCount: number, avgDaysLate: number|null, invoicesPaid: number }, feeText?: string }} input
 */
export async function writeReminderCopy(ai, { facts, tone, client, business, history, feeText }) {
  const lang = LANG_NAMES[/** @type {keyof typeof LANG_NAMES} */ (facts.lang)] || 'English';
  const system = [
    `You write payment reminder emails for a freelancer called ${business.name}.`,
    `Write in ${lang}. Tone: ${tone} (friendly = warm nudge, polite = assume an oversight, firm = clear request with a deadline this week, final = last notice before pausing work; never threatening or rude).`,
    'Rules: 60-140 words. Plain text, short paragraphs separated by a blank line. Start with a greeting using the first name.',
    'Use the invoice number and the amount EXACTLY as given. Do not mention any other amount, date math, interest or legal action not given. No links, no signature (both are added automatically).',
    'Reply with JSON only: {"subject": "...", "body": "..."}',
  ].join('\n');
  const user = JSON.stringify({
    clientFirstName: facts.vars.client,
    company: client.company || '',
    invoiceNumber: facts.vars.number,
    amountDue: facts.vars.amount,
    dueDate: facts.vars.due,
    daysOverdue: facts.st.daysOverdue,
    daysUntilDue: facts.st.daysUntilDue ?? 0,
    partiallyPaid: facts.st.paid > 0,
    note: feeText ? 'A late-fee sentence is appended automatically; do not mention fees.' : undefined,
    clientHistory: history,
    relationshipNotes: client.notes || '',
  });
  const r = await ai.generate({
    system,
    messages: [{ role: 'user', content: user }],
    json: true,
    temperature: 0.5,
    maxTokens: 1024,
    parse: (text) => guardCopy(text, { number: facts.vars.number, amount: facts.vars.amount, fee: feeText }),
  });
  return { ...r.data, model: r.target };
}
