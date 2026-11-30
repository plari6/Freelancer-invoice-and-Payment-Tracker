// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { formatMoney, fromMinor } from './money.js';
import { formatDate } from './dates.js';
import { invoiceState } from './invoice.js';
import { t, localeFor } from './i18n.js';

/** Payment URL for an invoice: explicit per-invoice URL, else the business template. */
export function paymentUrlFor(inv, business, balanceMinor, client) {
  if (inv.paymentUrl) return inv.paymentUrl;
  if (!business.paymentLink) return '';
  const enc = encodeURIComponent;
  return String(business.paymentLink)
    .replace(/\{number\}/g, enc(inv.number))
    .replace(/\{amount\}/g, enc(fromMinor(balanceMinor, inv.currency).toFixed(decimalsOf(inv.currency))))
    .replace(/\{amountMinor\}/g, enc(String(balanceMinor)))
    .replace(/\{currency\}/g, enc(inv.currency))
    .replace(/\{email\}/g, enc(client?.email || ''));
}

function decimalsOf(currency) {
  return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
}

function hexOk(c, fallback) {
  return /^#?[0-9a-f]{6}$/i.test(String(c || '')) ? (String(c).startsWith('#') ? c : `#${c}`) : fallback;
}

/** Lighten a hex colour towards white (for zebra rows / boxes). */
function tint(hex, amount) {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(v + (255 - v) * amount));
  return `#${ch.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Standard PDF fonts only cover WinAnsi (Latin-1 + €). Intl output contains narrow/no-break spaces
 * (fr-FR "1 234,50 €") that would print as garbage, so normalise them. With a custom TTF
 * (business.font) the text is passed through untouched.
 */
function makeText(customFont) {
  if (customFont) return (s) => String(s ?? '');
  return (s) =>
    String(s ?? '')
      .replace(/[    ]/g, ' ')
      .replace(/[‘’]/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/[–—]/g, '-')
      .replace(/[^\x00-\xFF€]/g, '?');
}

function resolveAsset(p, baseDir) {
  if (!p) return '';
  const full = path.isAbsolute(p) ? p : path.join(baseDir || '.', p);
  return fs.existsSync(full) ? full : '';
}

function setupDoc(business, baseDir, title) {
  const doc = new PDFDocument({ size: business.pageSize || 'A4', margin: 50, bufferPages: true, info: { Title: title, Author: business.name, Creator: 'invtrack' } });
  const font = resolveAsset(business.font, baseDir);
  const fontBold = resolveAsset(business.fontBold, baseDir) || font;
  if (font) {
    doc.registerFont('body', font);
    doc.registerFont('bold', fontBold);
  }
  const F = { body: font ? 'body' : 'Helvetica', bold: font ? 'bold' : 'Helvetica-Bold' };
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  return { doc, F, txt: makeText(Boolean(font)), done };
}

function drawHeader(doc, F, txt, { business, baseDir, brand, title, subtitle }) {
  const W = doc.page.width;
  const M = doc.page.margins.left;
  doc.rect(0, 0, W, 8).fill(brand);
  const top = 36;
  const logo = resolveAsset(business.logo, baseDir);
  let leftBottom = top;
  if (logo) {
    try {
      doc.image(logo, M, top, { fit: [150, 60] });
      leftBottom = top + 66;
    } catch {
      leftBottom = top;
    }
  }
  if (leftBottom === top) {
    doc.font(F.bold).fontSize(20).fillColor(brand).text(txt(business.name), M, top, { width: (W - 2 * M) / 2 - 10 });
    leftBottom = doc.y + 4;
  }
  // Title on the right half, shrunk to fit so it never runs into the logo / business name.
  const titleW = (W - 2 * M) / 2 - 10;
  let size = 24;
  doc.font(F.bold);
  while (size > 12 && doc.fontSize(size).widthOfString(txt(title)) > titleW) size -= 1;
  doc.fontSize(size).fillColor(hexOk(business.accentColor, '#111827')).text(txt(title), W - M - titleW, top, { width: titleW, align: 'right' });
  if (subtitle) doc.font(F.body).fontSize(11).fillColor('#6B7280').text(txt(subtitle), W - M - titleW, doc.y + 2, { width: titleW, align: 'right' });

  // Business details under the logo/name
  const details = [logo ? business.name : '', business.legalName && business.legalName !== business.name ? business.legalName : '', ...(business.address || []), business.email, business.phone, business.website, business.taxId ? `${t(business.language).pdf.taxId}: ${business.taxId}` : '']
    .filter(Boolean);
  doc.font(F.body).fontSize(9).fillColor('#374151');
  let y = leftBottom;
  for (const line of details) {
    doc.text(txt(line), M, y, { width: 260 });
    y = doc.y + 1;
  }
  return Math.max(y, doc.y) + 18;
}

function drawFooters(doc, F, txt, { business, L, brand }) {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const W = doc.page.width;
    const H = doc.page.height;
    const M = doc.page.margins.left;
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0; // allow writing in the margin without triggering a new page
    doc.moveTo(M, H - 42).lineTo(W - M, H - 42).lineWidth(0.5).strokeColor('#E5E7EB').stroke();
    doc.font(F.body).fontSize(8).fillColor('#6B7280');
    if (business.footer) doc.text(txt(business.footer), M, H - 34, { width: W - 2 * M - 80, lineBreak: false, ellipsis: true });
    doc.text(`${L.page} ${i + 1} ${L.of} ${range.count}`, W - M - 80, H - 34, { width: 80, align: 'right', lineBreak: false });
    doc.rect(0, H - 6, W, 6).fill(brand);
    doc.page.margins.bottom = bottom;
  }
}

function stamp(doc, F, text, color) {
  doc.switchToPage(0);
  const W = doc.page.width;
  doc.save();
  doc.rotate(-24, { origin: [W / 2, 300] });
  doc.font(F.bold).fontSize(64).fillColor(color).fillOpacity(0.13).text(text, 0, 270, { width: W, align: 'center', lineBreak: false });
  doc.restore();
  doc.fillOpacity(1);
}

/**
 * Render a branded invoice PDF and return its bytes.
 * @param {{ invoice: any, client: any, business: any, baseDir?: string, today: string }} opts
 */
export async function renderInvoicePdf({ invoice: inv, client, business, baseDir, today }) {
  const lang = client?.language || business.language || 'en';
  const L = t(lang).pdf;
  const locale = localeFor(lang, business.locale);
  const money = (m) => formatMoney(m, inv.currency, locale);
  const date = (d) => formatDate(d, locale);
  const st = invoiceState(inv, today);
  const brand = hexOk(business.brandColor, '#4F46E5');
  const { doc, F, txt, done } = setupDoc(business, baseDir, `${L.invoice} ${inv.number}`);
  const W = doc.page.width;
  const M = doc.page.margins.left;
  const CW = W - 2 * M;
  const bottomLimit = () => doc.page.height - doc.page.margins.bottom - 30;

  let y = drawHeader(doc, F, txt, { business, baseDir, brand, title: L.invoice, subtitle: `${L.invoiceNo} ${inv.number}` });

  // Bill-to (left) and meta box (right)
  const boxW = 210;
  const boxX = W - M - boxW;
  const metaRows = [
    [L.issueDate, date(inv.issueDate)],
    [L.dueDate, date(inv.dueDate)],
    ...(inv.poNumber ? [[L.po, inv.poNumber]] : []),
  ];
  const boxH = 18 + metaRows.length * 16 + 34;
  doc.roundedRect(boxX, y, boxW, boxH, 6).fill(tint(brand, 0.92));
  let my = y + 10;
  for (const [k, v] of metaRows) {
    doc.font(F.body).fontSize(9).fillColor('#4B5563').text(txt(k), boxX + 12, my, { width: 90 });
    doc.font(F.bold).fontSize(9).fillColor('#111827').text(txt(v), boxX + 100, my, { width: boxW - 112, align: 'right' });
    my += 16;
  }
  doc.font(F.bold).fontSize(10).fillColor(brand).text(txt(L.balance), boxX + 12, my + 6, { width: 90 });
  doc.font(F.bold).fontSize(14).fillColor(brand).text(txt(money(Math.max(st.balance, 0))), boxX + 90, my + 3, { width: boxW - 102, align: 'right' });

  doc.font(F.bold).fontSize(9).fillColor(brand).text(txt(L.billTo.toUpperCase()), M, y, { characterSpacing: 0.5 });
  const billLines = [client?.company, client?.name && client?.name !== client?.company ? client.name : '', ...(client?.address || []), client?.email, client?.taxId ? `${L.taxId}: ${client.taxId}` : ''].filter(Boolean);
  doc.moveDown(0.3);
  billLines.forEach((line, i) => doc.font(i === 0 ? F.bold : F.body).fontSize(i === 0 ? 11 : 9).fillColor('#111827').text(txt(line), M, doc.y, { width: CW - boxW - 30 }));
  y = Math.max(doc.y, y + boxH) + 24;

  // Items table
  const cols = [
    { key: 'description', label: L.description, w: CW - 70 - 90 - 95, align: 'left' },
    { key: 'qty', label: L.qty, w: 70, align: 'right' },
    { key: 'unit', label: L.unitPrice, w: 90, align: 'right' },
    { key: 'amount', label: L.amount, w: 95, align: 'right' },
  ];
  const tableHeader = () => {
    doc.rect(M, y, CW, 22).fill(brand);
    let x = M;
    for (const c of cols) {
      doc.font(F.bold).fontSize(9).fillColor('#FFFFFF').text(txt(c.label), x + 8, y + 7, { width: c.w - 16, align: /** @type {any} */ (c.align) });
      x += c.w;
    }
    y += 22;
  };
  tableHeader();
  st.lines.forEach((line, i) => {
    const qty = `${Number(line.quantity.toFixed(3))}${line.unit ? ` ${line.unit}` : ''}`;
    const taxNote = line.taxRate ? ` (${!business.taxLabel || business.taxLabel === 'Tax' ? L.tax : business.taxLabel} ${line.taxRate}%)` : '';
    const cells = { description: line.description, qty, unit: money(line.unitPrice), amount: money(line.amount) };
    doc.font(F.body).fontSize(9);
    const h = Math.max(20, doc.heightOfString(txt(line.description), { width: cols[0].w - 16 }) + 12);
    if (y + h > bottomLimit()) {
      doc.addPage();
      y = doc.page.margins.top;
      tableHeader();
    }
    if (i % 2 === 1) doc.rect(M, y, CW, h).fill(tint(brand, 0.96));
    let x = M;
    for (const c of cols) {
      doc.font(F.body).fontSize(9).fillColor('#111827').text(txt(cells[c.key]), x + 8, y + 6, { width: c.w - 16, align: /** @type {any} */ (c.align) });
      if (c.key === 'description' && taxNote && st.taxes.length > 1) doc.fontSize(7).fillColor('#6B7280').text(txt(taxNote), x + 8, doc.y, { width: c.w - 16 });
      x += c.w;
    }
    y += h;
  });
  doc.moveTo(M, y).lineTo(W - M, y).lineWidth(0.5).strokeColor('#D1D5DB').stroke();
  y += 12;

  // Totals
  const totals = [[L.subtotal, money(st.subtotal)]];
  if (st.discount) totals.push([`${L.discount}${inv.discount?.type === 'percent' ? ` (${inv.discount.value}%)` : ''}`, `-${money(st.discount)}`]);
  const taxLabel = !business.taxLabel || business.taxLabel === 'Tax' ? L.tax : business.taxLabel;
  for (const tx of st.taxes) totals.push([`${taxLabel} ${tx.rate}%`, money(tx.amount)]);
  totals.push([L.total, money(st.total)]);
  for (const f of inv.fees || []) totals.push([f.label, money(f.amount)]);
  if (st.paid) totals.push([L.paid, `-${money(st.paid)}`]);
  const tW = 250;
  const tX = W - M - tW;
  if (y + totals.length * 18 + 40 > bottomLimit()) {
    doc.addPage();
    y = doc.page.margins.top;
  }
  for (const [k, v] of totals) {
    const strong = k === L.total;
    doc.font(strong ? F.bold : F.body).fontSize(strong ? 10 : 9).fillColor('#111827');
    doc.text(txt(k), tX, y, { width: 140 });
    doc.text(txt(v), tX + 120, y, { width: tW - 120, align: 'right' });
    y += 18;
  }
  doc.roundedRect(tX, y, tW, 30, 5).fill(brand);
  doc.font(F.bold).fontSize(11).fillColor('#FFFFFF').text(txt(L.balance), tX + 12, y + 10, { width: 120 });
  doc.text(txt(money(Math.max(st.balance, 0))), tX + 110, y + 10, { width: tW - 122, align: 'right' });
  y += 50;

  // Payment instructions + pay link + QR
  const payUrl = st.balance > 0 && inv.status !== 'void' ? paymentUrlFor(inv, business, st.balance, client) : '';
  const qrSize = payUrl ? 90 : 0;
  const payText = business.paymentInstructions || '';
  doc.font(F.body).fontSize(9);
  const payH = Math.max(qrSize + 20, doc.heightOfString(txt(payText), { width: CW - qrSize - 30 }) + (payUrl ? 40 : 24));
  if (payText || payUrl) {
    if (y + payH > bottomLimit()) {
      doc.addPage();
      y = doc.page.margins.top;
    }
    doc.font(F.bold).fontSize(10).fillColor(brand).text(txt(L.payment), M, y);
    doc.font(F.body).fontSize(9).fillColor('#374151').text(txt(payText), M, doc.y + 4, { width: CW - qrSize - 30 });
    if (payUrl) {
      doc.moveDown(0.6);
      doc.font(F.bold).fontSize(10).fillColor(brand).text(txt(`${L.payOnline} »`), M, doc.y, { link: payUrl, underline: true, width: CW - qrSize - 30 });
      try {
        const qr = await QRCode.toBuffer(payUrl, { margin: 1, width: 300, color: { dark: '#111827', light: '#FFFFFF' } });
        doc.image(qr, W - M - qrSize, y, { width: qrSize, link: payUrl });
      } catch {}
    }
    y = Math.max(doc.y, y + qrSize) + 20;
  }

  const notes = [inv.notes, inv.terms || business.notes].filter(Boolean).join('\n\n');
  if (notes) {
    doc.font(F.body).fontSize(9);
    if (y + doc.heightOfString(txt(notes), { width: CW }) + 20 > bottomLimit()) {
      doc.addPage();
      y = doc.page.margins.top;
    }
    doc.font(F.bold).fontSize(10).fillColor(brand).text(txt(L.notes), M, y);
    doc.font(F.body).fontSize(9).fillColor('#374151').text(txt(notes), M, doc.y + 4, { width: CW });
  }

  if (st.status === 'paid') stamp(doc, F, txt(L.stampPaid), '#059669');
  else if (st.status === 'overdue') stamp(doc, F, txt(L.stampOverdue), '#DC2626');
  else if (st.status === 'void') stamp(doc, F, txt(L.stampVoid), '#6B7280');

  drawFooters(doc, F, txt, { business, L, brand });
  doc.end();
  return done;
}

/** Statement of account: every open invoice of one client with ageing. */
export async function renderStatementPdf({ client, invoices, business, baseDir, today }) {
  const lang = client?.language || business.language || 'en';
  const L = t(lang).pdf;
  const locale = localeFor(lang, business.locale);
  const brand = hexOk(business.brandColor, '#4F46E5');
  const { doc, F, txt, done } = setupDoc(business, baseDir, L.statement);
  const W = doc.page.width;
  const M = doc.page.margins.left;
  const CW = W - 2 * M;
  let y = drawHeader(doc, F, txt, { business, baseDir, brand, title: L.statement, subtitle: `${L.asOf} ${formatDate(today, locale)}` });

  doc.font(F.bold).fontSize(9).fillColor(brand).text(txt(L.billTo.toUpperCase()), M, y);
  [client.company, client.name, client.email].filter(Boolean).forEach((line, i) => doc.font(i ? F.body : F.bold).fontSize(i ? 9 : 11).fillColor('#111827').text(txt(line), M, doc.y));
  y = doc.y + 20;

  const cols = [
    [L.invoiceNo, 92, 'left'],
    [L.issueDate, 74, 'left'],
    [L.dueDate, 74, 'left'],
    [L.status, CW - 92 - 74 - 74 - 86 - 86, 'left'],
    [L.total, 86, 'right'],
    [L.balance, 86, 'right'],
  ];
  const head = () => {
    doc.rect(M, y, CW, 22).fill(brand);
    let x = M;
    for (const [label, w, align] of cols) {
      doc.font(F.bold).fontSize(8).fillColor('#FFFFFF').text(txt(label), x + 6, y + 7, { width: Number(w) - 12, align: /** @type {any} */ (align) });
      x += Number(w);
    }
    y += 22;
  };
  head();
  const totals = new Map();
  invoices.forEach((inv, i) => {
    const st = invoiceState(inv, today);
    totals.set(inv.currency, (totals.get(inv.currency) || 0) + st.balance);
    if (y + 20 > doc.page.height - 90) {
      doc.addPage();
      y = doc.page.margins.top;
      head();
    }
    if (i % 2) doc.rect(M, y, CW, 20).fill(tint(brand, 0.96));
    const status = st.status === 'overdue' ? `${L.stampOverdue} ${st.daysOverdue}d` : st.status.toUpperCase();
    const cells = [inv.number, formatDate(inv.issueDate, locale), formatDate(inv.dueDate, locale), status, formatMoney(st.total + st.fees, inv.currency, locale), formatMoney(st.balance, inv.currency, locale)];
    let x = M;
    cols.forEach(([, w, align], k) => {
      doc.font(k === 5 ? F.bold : F.body).fontSize(8).fillColor(k === 3 && st.status === 'overdue' ? '#DC2626' : '#111827').text(txt(cells[k]), x + 6, y + 6, { width: Number(w) - 12, align: /** @type {any} */ (align), lineBreak: false });
      x += Number(w);
    });
    y += 20;
  });
  y += 14;
  for (const [cur, bal] of totals) {
    doc.roundedRect(W - M - 250, y, 250, 28, 5).fill(brand);
    doc.font(F.bold).fontSize(10).fillColor('#FFFFFF').text(txt(`${L.totalOutstanding} (${cur})`), W - M - 240, y + 9, { width: 130 });
    doc.text(txt(formatMoney(bal, cur, locale)), W - M - 120, y + 9, { width: 110, align: 'right' });
    y += 36;
  }
  if (business.paymentInstructions) {
    doc.font(F.bold).fontSize(10).fillColor(brand).text(txt(L.payment), M, y + 10);
    doc.font(F.body).fontSize(9).fillColor('#374151').text(txt(business.paymentInstructions), M, doc.y + 4, { width: CW });
  }
  drawFooters(doc, F, txt, { business, L, brand });
  doc.end();
  return done;
}
