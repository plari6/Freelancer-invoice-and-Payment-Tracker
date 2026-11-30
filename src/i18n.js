// @ts-check
// PDF labels and email copy per language. Placeholders: {client} {number} {amount} {total}
// {due} {days} {business} {fee}. Keep every message short, specific and polite: the goal is
// to get paid while keeping the client.

const en = {
  pdf: {
    tax: 'Tax', invoice: 'INVOICE', billTo: 'Bill to', invoiceNo: 'Invoice #', issueDate: 'Issue date', dueDate: 'Due date', po: 'PO number',
    description: 'Description', qty: 'Qty', unitPrice: 'Unit price', amount: 'Amount', subtotal: 'Subtotal', discount: 'Discount',
    total: 'Total', paid: 'Paid', balance: 'Balance due', payment: 'How to pay', payOnline: 'Pay online', notes: 'Notes',
    taxId: 'Tax ID', page: 'Page', of: 'of', stampPaid: 'PAID', stampOverdue: 'OVERDUE', stampVoid: 'VOID', fees: 'Fees',
    statement: 'STATEMENT OF ACCOUNT', asOf: 'As of', status: 'Status', totalOutstanding: 'Total outstanding',
  },
  email: {
    invoiceSubject: 'Invoice {number} from {business} ({amount})',
    invoiceBody: 'Hi {client},\n\nPlease find attached invoice {number} for {amount}, due on {due}.\n\nThank you for your business!',
    upcomingSubject: 'Friendly reminder: invoice {number} is due on {due}',
    upcomingBody: 'Hi {client},\n\nJust a friendly heads-up that invoice {number} for {amount} is due on {due} (in {days} days).\n\nIf it is already scheduled, thank you - no action needed.',
    dueSubject: 'Invoice {number} is due today',
    dueBody: 'Hi {client},\n\nA quick reminder that invoice {number} for {amount} is due today ({due}).\n\nIf you have already paid, thank you, and please ignore this email.',
    politeSubject: 'Invoice {number} is {days} days overdue',
    politeBody: 'Hi {client},\n\nIt looks like invoice {number} for {amount} was due on {due} and is still open. It may simply have slipped through - could you take a look when you have a moment?\n\nIf you have already paid, please reply with the payment date so I can match it.',
    firmSubject: 'Payment overdue: invoice {number} ({amount})',
    firmBody: 'Hi {client},\n\nInvoice {number} for {amount} is now {days} days past its due date ({due}). Please arrange payment this week, or let me know if there is a problem with the invoice so we can sort it out.',
    finalSubject: 'Final notice: invoice {number} is {days} days overdue',
    finalBody: 'Hi {client},\n\nThis is a final notice for invoice {number}: {amount} has been outstanding for {days} days (due {due}).\n\nPlease pay within 7 days or contact me to agree a payment plan. Otherwise I will have to pause further work and pursue the outstanding amount.',
    feeLine: 'A late fee of {fee} has been added in line with the payment terms.',
    feeWarning: 'Please note that late payments may incur a late fee as per the payment terms.',
    thanksSubject: 'Payment received for invoice {number} - thank you!',
    thanksBody: 'Hi {client},\n\nThank you! I have received your payment of {amount} for invoice {number}.',
    thanksPartial: 'The remaining balance is {balance}.',
    statementSubject: 'Statement of account from {business}',
    statementBody: 'Hi {client},\n\nPlease find attached your statement of account. The total outstanding is {amount}.',
    payButton: 'Pay invoice online', signoff: 'Best regards,', balance: 'Balance due', dueOn: 'Due date', invoice: 'Invoice',
    alreadyPaid: 'Already paid? Just reply to this email and I will update my records.',
  },
};

const es = {
  pdf: {
    tax: 'IVA', invoice: 'FACTURA', billTo: 'Facturar a', invoiceNo: 'Factura n.º', issueDate: 'Fecha de emisión', dueDate: 'Vencimiento', po: 'N.º de pedido',
    description: 'Descripción', qty: 'Cant.', unitPrice: 'Precio unit.', amount: 'Importe', subtotal: 'Subtotal', discount: 'Descuento',
    total: 'Total', paid: 'Pagado', balance: 'Saldo pendiente', payment: 'Cómo pagar', payOnline: 'Pagar en línea', notes: 'Notas',
    taxId: 'NIF/CIF', page: 'Página', of: 'de', stampPaid: 'PAGADA', stampOverdue: 'VENCIDA', stampVoid: 'ANULADA', fees: 'Recargos',
    statement: 'ESTADO DE CUENTA', asOf: 'A fecha de', status: 'Estado', totalOutstanding: 'Total pendiente',
  },
  email: {
    invoiceSubject: 'Factura {number} de {business} ({amount})',
    invoiceBody: 'Hola {client}:\n\nAdjunto la factura {number} por {amount}, con vencimiento el {due}.\n\n¡Gracias por confiar en nosotros!',
    upcomingSubject: 'Recordatorio: la factura {number} vence el {due}',
    upcomingBody: 'Hola {client}:\n\nUn recordatorio amable: la factura {number} por {amount} vence el {due} (en {days} días).\n\nSi ya está programado el pago, gracias, no hace falta hacer nada.',
    dueSubject: 'La factura {number} vence hoy',
    dueBody: 'Hola {client}:\n\nTe recuerdo que la factura {number} por {amount} vence hoy ({due}).\n\nSi ya la has pagado, gracias, y puedes ignorar este correo.',
    politeSubject: 'La factura {number} lleva {days} días vencida',
    politeBody: 'Hola {client}:\n\nParece que la factura {number} por {amount} venció el {due} y sigue pendiente. Puede que se haya pasado por alto; ¿podrías revisarla cuando tengas un momento?\n\nSi ya la has pagado, respóndeme con la fecha del pago para conciliarlo.',
    firmSubject: 'Pago vencido: factura {number} ({amount})',
    firmBody: 'Hola {client}:\n\nLa factura {number} por {amount} lleva {days} días vencida (vencimiento {due}). Por favor, organiza el pago esta semana o avísame si hay algún problema con la factura.',
    finalSubject: 'Último aviso: factura {number} con {days} días de retraso',
    finalBody: 'Hola {client}:\n\nEste es el último aviso sobre la factura {number}: {amount} pendiente desde hace {days} días (vencimiento {due}).\n\nPor favor, paga en un plazo de 7 días o contacta conmigo para acordar un plan de pago. De lo contrario, tendré que pausar el trabajo y reclamar el importe pendiente.',
    feeLine: 'Se ha añadido un recargo por demora de {fee} según las condiciones de pago.',
    feeWarning: 'Ten en cuenta que los pagos tardíos pueden generar un recargo según las condiciones de pago.',
    thanksSubject: 'Pago recibido de la factura {number}, ¡gracias!',
    thanksBody: 'Hola {client}:\n\n¡Gracias! He recibido tu pago de {amount} de la factura {number}.',
    thanksPartial: 'El saldo pendiente es {balance}.',
    statementSubject: 'Estado de cuenta de {business}',
    statementBody: 'Hola {client}:\n\nAdjunto tu estado de cuenta. El total pendiente es {amount}.',
    payButton: 'Pagar factura en línea', signoff: 'Saludos cordiales,', balance: 'Saldo pendiente', dueOn: 'Vencimiento', invoice: 'Factura',
    alreadyPaid: '¿Ya has pagado? Responde a este correo y actualizaré mis registros.',
  },
};

const fr = {
  pdf: {
    tax: 'TVA', invoice: 'FACTURE', billTo: 'Facturé à', invoiceNo: 'Facture n°', issueDate: "Date d'émission", dueDate: "Date d'échéance", po: 'N° de commande',
    description: 'Description', qty: 'Qté', unitPrice: 'Prix unit.', amount: 'Montant', subtotal: 'Sous-total', discount: 'Remise',
    total: 'Total', paid: 'Payé', balance: 'Reste à payer', payment: 'Modalités de paiement', payOnline: 'Payer en ligne', notes: 'Notes',
    taxId: 'N° TVA', page: 'Page', of: 'sur', stampPaid: 'PAYÉE', stampOverdue: 'EN RETARD', stampVoid: 'ANNULÉE', fees: 'Frais',
    statement: 'RELEVÉ DE COMPTE', asOf: 'Au', status: 'Statut', totalOutstanding: 'Total dû',
  },
  email: {
    invoiceSubject: 'Facture {number} de {business} ({amount})',
    invoiceBody: 'Bonjour {client},\n\nVeuillez trouver ci-joint la facture {number} d\'un montant de {amount}, à régler avant le {due}.\n\nMerci pour votre confiance !',
    upcomingSubject: 'Rappel : la facture {number} arrive à échéance le {due}',
    upcomingBody: 'Bonjour {client},\n\nPetit rappel : la facture {number} de {amount} arrive à échéance le {due} (dans {days} jours).\n\nSi le paiement est déjà programmé, merci, aucune action n\'est nécessaire.',
    dueSubject: 'La facture {number} arrive à échéance aujourd\'hui',
    dueBody: 'Bonjour {client},\n\nPetit rappel : la facture {number} de {amount} arrive à échéance aujourd\'hui ({due}).\n\nSi vous avez déjà payé, merci et ignorez ce message.',
    politeSubject: 'La facture {number} est en retard de {days} jours',
    politeBody: 'Bonjour {client},\n\nLa facture {number} de {amount} était due le {due} et reste impayée. Elle a peut-être échappé à votre attention : pourriez-vous y jeter un œil ?\n\nSi vous avez déjà payé, indiquez-moi la date du paiement afin que je puisse le rapprocher.',
    firmSubject: 'Paiement en retard : facture {number} ({amount})',
    firmBody: 'Bonjour {client},\n\nLa facture {number} de {amount} a maintenant {days} jours de retard (échéance {due}). Merci d\'organiser le paiement cette semaine, ou de me signaler tout problème concernant la facture.',
    finalSubject: 'Dernier rappel : facture {number} en retard de {days} jours',
    finalBody: 'Bonjour {client},\n\nCeci est un dernier rappel pour la facture {number} : {amount} restent impayés depuis {days} jours (échéance {due}).\n\nMerci de régler sous 7 jours ou de me contacter pour convenir d\'un échéancier. À défaut, je devrai suspendre les travaux et engager le recouvrement.',
    feeLine: 'Des pénalités de retard de {fee} ont été ajoutées conformément aux conditions de paiement.',
    feeWarning: 'Les retards de paiement peuvent entraîner des pénalités conformément aux conditions de paiement.',
    thanksSubject: 'Paiement reçu pour la facture {number} - merci !',
    thanksBody: 'Bonjour {client},\n\nMerci ! J\'ai bien reçu votre paiement de {amount} pour la facture {number}.',
    thanksPartial: 'Le solde restant est de {balance}.',
    statementSubject: 'Relevé de compte de {business}',
    statementBody: 'Bonjour {client},\n\nVeuillez trouver ci-joint votre relevé de compte. Le total dû est de {amount}.',
    payButton: 'Payer la facture en ligne', signoff: 'Cordialement,', balance: 'Reste à payer', dueOn: 'Échéance', invoice: 'Facture',
    alreadyPaid: 'Déjà payé ? Répondez simplement à cet e-mail et je mettrai mes registres à jour.',
  },
};

const de = {
  pdf: {
    tax: 'MwSt.', invoice: 'RECHNUNG', billTo: 'Rechnung an', invoiceNo: 'Rechnungsnr.', issueDate: 'Rechnungsdatum', dueDate: 'Fällig am', po: 'Bestellnr.',
    description: 'Beschreibung', qty: 'Menge', unitPrice: 'Einzelpreis', amount: 'Betrag', subtotal: 'Zwischensumme', discount: 'Rabatt',
    total: 'Gesamt', paid: 'Bezahlt', balance: 'Offener Betrag', payment: 'Zahlungsinformationen', payOnline: 'Online bezahlen', notes: 'Hinweise',
    taxId: 'USt-IdNr.', page: 'Seite', of: 'von', stampPaid: 'BEZAHLT', stampOverdue: 'ÜBERFÄLLIG', stampVoid: 'STORNIERT', fees: 'Gebühren',
    statement: 'KONTOAUSZUG', asOf: 'Stand', status: 'Status', totalOutstanding: 'Offen gesamt',
  },
  email: {
    invoiceSubject: 'Rechnung {number} von {business} ({amount})',
    invoiceBody: 'Hallo {client},\n\nanbei erhalten Sie die Rechnung {number} über {amount}, fällig am {due}.\n\nVielen Dank für Ihren Auftrag!',
    upcomingSubject: 'Erinnerung: Rechnung {number} ist am {due} fällig',
    upcomingBody: 'Hallo {client},\n\nnur ein kurzer Hinweis: Die Rechnung {number} über {amount} ist am {due} fällig (in {days} Tagen).\n\nFalls die Zahlung bereits eingeplant ist, vielen Dank - Sie müssen nichts weiter tun.',
    dueSubject: 'Rechnung {number} ist heute fällig',
    dueBody: 'Hallo {client},\n\nkurze Erinnerung: Die Rechnung {number} über {amount} ist heute ({due}) fällig.\n\nFalls Sie bereits bezahlt haben, vielen Dank - bitte ignorieren Sie diese E-Mail.',
    politeSubject: 'Rechnung {number} ist seit {days} Tagen überfällig',
    politeBody: 'Hallo {client},\n\ndie Rechnung {number} über {amount} war am {due} fällig und ist noch offen. Vielleicht ist sie untergegangen - könnten Sie bei Gelegenheit kurz nachsehen?\n\nFalls Sie bereits bezahlt haben, nennen Sie mir bitte das Zahlungsdatum, damit ich die Zahlung zuordnen kann.',
    firmSubject: 'Zahlung überfällig: Rechnung {number} ({amount})',
    firmBody: 'Hallo {client},\n\ndie Rechnung {number} über {amount} ist nun {days} Tage überfällig (fällig am {due}). Bitte veranlassen Sie die Zahlung diese Woche oder sagen Sie mir Bescheid, falls es ein Problem mit der Rechnung gibt.',
    finalSubject: 'Letzte Mahnung: Rechnung {number} seit {days} Tagen überfällig',
    finalBody: 'Hallo {client},\n\ndies ist die letzte Mahnung zur Rechnung {number}: {amount} sind seit {days} Tagen offen (fällig am {due}).\n\nBitte zahlen Sie innerhalb von 7 Tagen oder kontaktieren Sie mich, um eine Ratenzahlung zu vereinbaren. Andernfalls muss ich weitere Arbeiten pausieren und den offenen Betrag einfordern.',
    feeLine: 'Gemäß den Zahlungsbedingungen wurde eine Verzugsgebühr von {fee} hinzugefügt.',
    feeWarning: 'Bitte beachten Sie, dass bei verspäteter Zahlung gemäß den Zahlungsbedingungen Verzugsgebühren anfallen können.',
    thanksSubject: 'Zahlung für Rechnung {number} erhalten - vielen Dank!',
    thanksBody: 'Hallo {client},\n\nvielen Dank! Ich habe Ihre Zahlung über {amount} für die Rechnung {number} erhalten.',
    thanksPartial: 'Der verbleibende Betrag beträgt {balance}.',
    statementSubject: 'Kontoauszug von {business}',
    statementBody: 'Hallo {client},\n\nanbei erhalten Sie Ihren Kontoauszug. Offen sind insgesamt {amount}.',
    payButton: 'Rechnung online bezahlen', signoff: 'Mit freundlichen Grüßen,', balance: 'Offener Betrag', dueOn: 'Fällig am', invoice: 'Rechnung',
    alreadyPaid: 'Bereits bezahlt? Antworten Sie einfach auf diese E-Mail, dann aktualisiere ich meine Unterlagen.',
  },
};

export const LANGUAGES = { en, es, fr, de };

export function t(lang) {
  return LANGUAGES[/** @type {keyof typeof LANGUAGES} */ (String(lang || 'en').slice(0, 2).toLowerCase())] || en;
}

export function fill(template, vars) {
  return String(template).replace(/\{(\w+)\}/g, (m, k) => (vars[k] === undefined || vars[k] === null ? m : String(vars[k])));
}

/** Locale used for numbers/dates in a language when the business locale is for another language. */
export function localeFor(lang, businessLocale) {
  const l = String(lang || 'en').slice(0, 2).toLowerCase();
  if (String(businessLocale || '').toLowerCase().startsWith(l)) return businessLocale;
  return { en: 'en-US', es: 'es-ES', fr: 'fr-FR', de: 'de-DE' }[l] || 'en-US';
}
