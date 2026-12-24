import nodemailer from 'nodemailer';
import { log } from '../lib/logger.js';
import { googleConnectionStatus, sendGoogleEmail } from './google-email.js';
import {
  emailConfigStatus, normalizeEmail, sanitizeEmailError,
  smtpTransportOptions, validEmail
} from '../utils/email-config.js';
import { inlineSignatureImage } from '../utils/email-reply.js';

const EMAIL_THEME = { surface: '#FFFFFF', ink: '#000000', border: '#000000' };
const RFQ_SIGNATURE_CID = 'rfq-sender-signature';

let cachedTransport = null;
let cachedKey = '';

function transportKey() {
  const config = emailConfigStatus();
  return [config.hostConfigured, config.port, config.secure, config.from].join('|');
}

export function getTransporter(override = null) {
  if (override) return override;
  const key = transportKey();
  if (!cachedTransport || cachedKey !== key) {
    cachedTransport = nodemailer.createTransport(smtpTransportOptions());
    cachedKey = key;
  }
  return cachedTransport;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

function htmlParagraphs(lines) {
  return lines.map((line) => `<p style="margin:0 0 12px;line-height:1.55">${escapeHtml(line)}</p>`).join('');
}

function appUrl(path) {
  const config = emailConfigStatus();
  if (!/^https?:\/\//i.test(config.appBaseUrl)) {
    const error = new Error('The public frontend URL is unavailable. Start the response tunnel before sending public links.');
    error.status = 503;
    error.code = 'PUBLIC_FRONTEND_UNAVAILABLE';
    throw error;
  }
  return `${config.appBaseUrl.replace(/\/+$/, '')}${path}`;
}

// Public signed links use real path segments (not hash/query) so mail clients,
// link scanners and copied links do not strip the token. Legacy hash links
// remain supported by the frontend route parser.
export function supplierLink(token) {
  return appUrl(`/supplier/rfq/${encodeURIComponent(token)}`);
}

export function sharedSupplierRfqLink(token) {
  return appUrl(`/supplier/rfq/shared/${encodeURIComponent(token)}`);
}

// Each Committee member receives their own token, so a decision submitted from
// one link cannot be attributed to or used to change another member's review.
export function committeeReviewLink(token) {
  return appUrl(`/committee-review/${encodeURIComponent(token)}`);
}

// Requisition response forms use the same real token path.
export function requestResponseLink(token) {
  return appUrl(`/response/${encodeURIComponent(token)}`);
}

export function purchaseOrderReviewLink(token) {
  return appUrl(`/po-approval/${encodeURIComponent(token)}`);
}

export function emergencyPaymentApprovalLink(token) {
  return appUrl(`/emergency-payment-approval/${encodeURIComponent(token)}`);
}

export function pettyCashPaymentConfirmationLink(token) {
  return appUrl(`/petty-cash-payment-confirmation/${encodeURIComponent(token)}`);
}

export function meetingInvitationRoute(meetingId, invitationReference = '') {
  const query = new URLSearchParams({ meeting: String(meetingId) });
  if (invitationReference) query.set('invite', String(invitationReference));
  return `#/admin/Internal%20Video%20%26%20Audio%20Conferencing?${query.toString()}`;
}

export function meetingInvitationLink(meetingId, invitationReference) {
  return appUrl(`/${meetingInvitationRoute(meetingId, invitationReference)}`);
}

export function supplierPricingLink(token) {
  return appUrl(`/supplier-pricing/${encodeURIComponent(token)}`);
}

// This invitation deliberately contains no administrative prices or financial
// totals. The supplier creates every figure on the private response page.
export function buildSupplierPricingEmail({
  supplierName, recipientEmail, reference, purchaseOrderReference,
  items = [], deliveryDate, submissionDeadline, message = '',
  rawToken, currency = 'RWF'
}) {
  const link = supplierPricingLink(rawToken);
  const itemLines = (Array.isArray(items) ? items : []).map((item) => (
    `${item.itemNo ? `${item.itemNo}. ` : ''}${item.description || item.itemName || 'Purchase order item'} — ${item.quantity} ${item.unit || 'unit'}`
  ));
  const lines = [
    `Dear ${supplierName || 'Supplier'},`,
    `Hope Haven invites you to submit prices for purchase order ${purchaseOrderReference}${reference ? ` (pricing request ${reference})` : ''}.`,
    'Requested items:',
    ...itemLines,
    deliveryDate ? `Expected delivery date: ${deliveryDate}.` : '',
    submissionDeadline ? `Submission deadline: ${submissionDeadline}.` : '',
    currency ? `Quotation currency: ${currency}.` : '',
    message ? `Message from Procurement: ${message}` : '',
    'Use the secure link below to open the purchase order and submit your prices.'
  ].filter(Boolean);
  return {
    to: recipientEmail,
    subject: `Submit supplier prices for purchase order ${purchaseOrderReference} · Hope Haven`,
    text: `${lines.join('\n\n')}\n\nOpen Purchase Order / Submit Prices:\n${link}\n`,
    html: wrapHtml(`Supplier pricing request · ${purchaseOrderReference}`, lines,
      { label: 'Open Purchase Order / Submit Prices', url: link })
  };
}

// The supplier receives the actual official purchase order, not the RFQ or the
// pricing form. The PDF is attached by the caller; this builder only formats
// the message body.
export function buildPurchaseOrderEmail({
  supplierName, recipientEmail, reference, purchaseOrderReference,
  total, deliveryDate, message = ''
}) {
  const lines = [
    `Dear ${supplierName || 'Supplier'},`,
    `Please find the official purchase order ${purchaseOrderReference}${reference && reference !== purchaseOrderReference ? ` (${reference})` : ''} attached.`,
    deliveryDate ? `Expected delivery date: ${deliveryDate}.` : '',
    total ? `Purchase order total: ${total}.` : '',
    message ? `Message from Procurement: ${message}` : '',
    'The attached signed document is the authoritative purchase order. Please keep it for your records.'
  ].filter(Boolean);
  return {
    to: recipientEmail,
    subject: `Official purchase order ${purchaseOrderReference} · Hope Haven`,
    text: `${lines.join('\n\n')}\n`,
    html: wrapHtml(`Official purchase order ${purchaseOrderReference}`, lines, null,
      'This purchase order was sent to the registered supplier contact. Please keep the attached signed document for your records.')
  };
}

// Sent to the registered supplier after Procurement allows a GRN. The caller
// attaches the generated PDF; the message never exposes internal addresses.
export function buildGoodReceivedNoteEmail({
  supplierName, recipientEmail, reference, purchaseOrderReference,
  lines = [], message = ''
}) {
  const itemLines = (Array.isArray(lines) ? lines : []).map((line) =>
    `${line.itemName || 'Received item'} — ${line.quantity} ${line.unit || 'unit'}${line.comment ? ` (${line.comment})` : ''}`
  );
  const body = [
    `Dear ${supplierName || 'Supplier'},`,
    `Please find good received note ${reference} for purchase order ${purchaseOrderReference || '—'} attached.`,
    ...(itemLines.length ? ['Received items:', ...itemLines] : []),
    message ? `Message from Procurement: ${message}` : '',
    'The attached document is the authoritative record of the goods received. Please keep it for your records.'
  ].filter(Boolean);
  return {
    to: recipientEmail,
    subject: `Good received note ${reference} · Hope Haven`,
    text: `${body.join('\n\n')}\n`,
    html: wrapHtml(`Good received note ${reference}`, body, null,
      'This good received note was sent only to the registered supplier contact for the purchase order.')
  };
}

export function procurementWorkspaceLink() {
  return appUrl('/#/admin/Procurement%20Processing');
}

function wrapHtml(title, lines, action = null, footer = null, extraHtml = '') {
  return `<!doctype html><html><body style="margin:0;background:${EMAIL_THEME.surface};padding:24px;font-family:Arial,sans-serif;color:${EMAIL_THEME.ink}">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:620px;margin:auto;background:${EMAIL_THEME.surface};border-radius:12px;overflow:hidden">
      <tr><td style="background:${EMAIL_THEME.surface};border-bottom:1px solid ${EMAIL_THEME.border};padding:20px 28px;color:${EMAIL_THEME.ink};font-size:16px;font-weight:bold">Hope Haven · Procurement &amp; Stores</td></tr>
      <tr><td style="padding:28px"><h1 style="font-size:20px;margin:0 0 18px">${escapeHtml(title)}</h1>
        ${htmlParagraphs(lines)}
        ${extraHtml}
        ${action ? `<p style="margin:24px 0"><a href="${escapeHtml(action.url)}" style="background:${EMAIL_THEME.surface};border:1px solid ${EMAIL_THEME.border};color:${EMAIL_THEME.ink};padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:bold;display:inline-block">${escapeHtml(action.label)}</a></p><p style="font-size:12px;color:${EMAIL_THEME.ink};word-break:break-all">${escapeHtml(action.url)}</p>` : ''}
        <p style="margin-top:24px;font-size:12px;color:${EMAIL_THEME.ink}">${escapeHtml(footer || 'This message was sent only to the Supplier named above. Do not forward the link; it is unique to your organization.')}</p>
      </td></tr>
    </table></body></html>`;
}

function emergencyPaymentApprovalHtml({
    recipientName, reference, title, amount, requestedDate,
    paymentMethodDetails, senderName, link
}) {
    const detailRow = (label, value) => `<tr>
      <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;color:#475569;font-size:13px">${escapeHtml(label)}</td>
      <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;color:#0f172a;font-size:13px;font-weight:bold">${escapeHtml(value)}</td>
    </tr>`;
    return `<!doctype html><html><body style="margin:0;background:#f1f5f9;padding:24px;font-family:Arial,sans-serif;color:#0f172a">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:620px;margin:auto;background:#ffffff;border:1px solid #cbd5e1;border-radius:14px;overflow:hidden">
        <tr><td style="background:#0f766e;padding:22px 28px;color:#ffffff">
          <div style="font-size:12px;font-weight:bold;letter-spacing:1px;text-transform:uppercase">Hope Haven · Procurement</div>
          <div style="margin-top:7px;font-size:21px;font-weight:bold">Emergency payment approval</div>
        </td></tr>
        <tr><td style="padding:26px 28px">
          <div style="display:inline-block;margin-bottom:16px;padding:6px 10px;border-radius:999px;background:#fef3c7;color:#92400e;font-size:12px;font-weight:bold">ACTION REQUIRED</div>
          <p style="margin:0 0 12px;line-height:1.55">Dear ${escapeHtml(recipientName || 'Reviewer')},</p>
          <p style="margin:0 0 18px;line-height:1.55;color:#334155">Please review this emergency payment request and record your decision using the secure form.</p>
          <div style="margin-bottom:16px;padding:14px 16px;border:1px solid #99f6e4;border-radius:10px;background:#f0fdfa">
            <div style="font-size:11px;color:#0f766e;font-weight:bold;text-transform:uppercase">Request reference</div>
            <div style="margin-top:4px;font-size:17px;font-weight:bold;color:#134e4a">${escapeHtml(reference)}</div>
            <div style="margin-top:8px;font-size:21px;font-weight:bold;color:#0f172a">${escapeHtml(amount)} RWF</div>
          </div>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">
            ${detailRow('Title', title)}
            ${detailRow('Requested date', requestedDate)}
            ${detailRow('Payment method', paymentMethodDetails)}
            ${detailRow('Submitted by', senderName)}
          </table>
          <p style="margin:24px 0 10px">
            <a href="${escapeHtml(link)}" style="display:inline-block;padding:13px 20px;border-radius:8px;background:#0f766e;color:#ffffff;text-decoration:none;font-size:14px;font-weight:bold">Review and decide</a>
          </p>
          <p style="margin:0;color:#64748b;font-size:12px;line-height:1.5">If the button does not work, open this secure link:<br><a href="${escapeHtml(link)}" style="color:#0f766e;word-break:break-all">${escapeHtml(link)}</a></p>
          <div style="margin-top:24px;padding-top:16px;border-top:1px solid #e2e8f0;color:#64748b;font-size:12px;line-height:1.5">This secure link is for the named recipient. Do not forward it.</div>
        </td></tr>
      </table>
    </body></html>`;
}

// A dedicated table-based layout for supplier RFQs. The plain-text version is
// kept for accessibility; this HTML is designed for Gmail, Outlook and phones.
function rfqEmailHtml({
  supplierName, requisitionDisplayReference, title, sender, dueDate, requiredBy,
  items = [], instructions = '', terms = '', notes = '', link = '', signatureHtml = ''
}) {
  const detailRow = (label, value) => value
    ? `<tr><td style="padding:7px 0;color:#64748b;font-size:12px;white-space:nowrap">${escapeHtml(label)}</td><td style="padding:7px 0;font-size:12px;font-weight:bold;color:#172a39">${escapeHtml(value)}</td></tr>`
    : '';
  const details = [
    detailRow('Requisition', requisitionDisplayReference),
    detailRow('Sent by', sender),
    detailRow('Quotation deadline', dueDate),
    detailRow('Required by', requiredBy)
  ].join('');
  const itemRows = (Array.isArray(items) ? items : []).map((item, index) => {
    const name = item.itemName || item.name || 'Requested item';
    const description = item.description || '—';
    const quantity = `${item.quantity ?? 0} ${item.unit || 'unit'}`;
    return `<tr>
        <td style="padding:12px 14px;border-bottom:1px solid #e6eeec;font-size:12px;color:#172a39"><span style="display:inline-block;width:20px;height:20px;line-height:20px;text-align:center;border-radius:50%;background:#e7f2f0;color:#123d3a;font-size:10px;font-weight:bold;margin-right:8px">${index + 1}</span><strong>${escapeHtml(name)}</strong></td>
        <td style="padding:12px 14px;border-bottom:1px solid #e6eeec;font-size:12px;color:#475569">${escapeHtml(description)}</td>
        <td style="padding:12px 14px;border-bottom:1px solid #e6eeec;font-size:12px;font-weight:bold;color:#172a39;white-space:nowrap">${escapeHtml(quantity)}</td>
      </tr>`;
  }).join('');
  const noteCard = (label, value) => value
    ? `<div style="margin-top:14px;padding:14px 16px;border-radius:10px;background:#f8fafc;border-left:4px solid #123d3a">
        <p style="margin:0 0 5px;font-size:10px;font-weight:bold;text-transform:uppercase;letter-spacing:.1em;color:#123d3a">${escapeHtml(label)}</p>
        <p style="margin:0;font-size:12px;line-height:1.6;color:#334155">${escapeHtml(value).replace(/\n/g, '<br>')}</p>
      </div>`
    : '';

  return `<!doctype html><html><body style="margin:0;background:#eef3f2;padding:24px 12px;font-family:Arial,Helvetica,sans-serif;color:#172a39">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:760px;margin:auto;background:#ffffff;border-radius:14px;overflow:hidden;box-shadow:0 10px 30px rgba(15,23,42,.08)">
      <tr><td style="background:#123d3a;padding:22px 28px;color:#ffffff">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr>
            <td style="font-size:18px;font-weight:bold;letter-spacing:.02em">Hope Haven</td>
            <td align="right" style="font-size:10px;font-weight:bold;text-transform:uppercase;letter-spacing:.14em">Procurement &amp; Stores</td>
          </tr>
        </table>
      </td></tr>
      <tr><td style="padding:30px 28px 8px">
        <p style="margin:0 0 8px;font-size:10px;font-weight:bold;text-transform:uppercase;letter-spacing:.16em;color:#123d3a">Request for Quotation</p>
        <h1 style="margin:0;font-size:26px;line-height:1.25;color:#0f2e2b">${escapeHtml(requisitionDisplayReference || 'Request for Quotation')}</h1>
        <p style="margin:10px 0 0;font-size:14px;line-height:1.6;color:#475569">Dear ${escapeHtml(supplierName || 'Supplier')},</p>
        <p style="margin:12px 0 0;font-size:14px;line-height:1.7;color:#334155">Hope Haven invites you to submit a quotation for this request. Review the requested items below, then use the secure button to open the full request and submit your prices.</p>
        ${title ? `<p style="margin:14px 0 0;display:inline-block;padding:7px 12px;border-radius:20px;background:#e7f2f0;color:#123d3a;font-size:12px;font-weight:bold">${escapeHtml(title)}</p>` : ''}
      </td></tr>
      <tr><td style="padding:18px 28px">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e6eeec;border-radius:10px;padding:16px 18px;background:#fbfdfc">
          <tr><td>${details}</td></tr>
        </table>
      </td></tr>
      <tr><td style="padding:4px 28px 18px">
        <h2 style="margin:0 0 10px;font-size:13px;text-transform:uppercase;letter-spacing:.1em;color:#123d3a">Requested items</h2>
        <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border:1px solid #e6eeec;border-radius:10px;overflow:hidden">
          <thead><tr style="background:#e7f2f0;color:#123d3a;text-align:left">
            <th style="padding:11px 14px;font-size:11px;text-transform:uppercase;letter-spacing:.06em">Item</th>
            <th style="padding:11px 14px;font-size:11px;text-transform:uppercase;letter-spacing:.06em">Description</th>
            <th style="padding:11px 14px;font-size:11px;text-transform:uppercase;letter-spacing:.06em">Quantity</th>
          </tr></thead>
          <tbody>${itemRows || `<tr><td colspan="3" style="padding:14px;color:#64748b">No items recorded.</td></tr>`}</tbody>
        </table>
        ${noteCard('Instructions to suppliers', instructions)}
        ${noteCard('Terms and conditions', terms)}
        ${noteCard('Additional information', notes)}
      </td></tr>
      <tr><td style="padding:8px 28px 26px">
        <p style="margin:0 0 12px;font-size:13px;font-weight:bold;color:#172a39">Ready to quote?</p>
        <a href="${escapeHtml(link)}" style="display:inline-block;background:#123d3a;color:#ffffff;padding:14px 24px;border-radius:9px;text-decoration:none;font-size:13px;font-weight:bold;box-shadow:0 6px 14px rgba(18,61,58,.2)">View RFQ &amp; Submit Quotation</a>
        <p style="margin:14px 0 0;font-size:11px;line-height:1.6;color:#475569">Secure link: <span style="word-break:break-all">${escapeHtml(link)}</span></p>
        ${signatureHtml}
      </td></tr>
      <tr><td style="padding:16px 28px;background:#f8fbfa;border-top:1px solid #e6eeec">
        <p style="margin:0;font-size:11px;line-height:1.6;color:#64748b">This link is shared with invited suppliers. Enter your supplier name in the quotation form before submitting.</p>
      </td></tr>
    </table></body></html>`;
}

export function buildRfqEmail({
  supplierName, requisitionDisplayReference, title, dueDate, requiredBy,
  items = [], instructions = '', terms = '', notes = '', rawToken, responseLink,
  senderName = '', senderSignature = ''
}) {
  const link = responseLink || supplierLink(rawToken);
  const sender = String(senderName || '').trim();
  const inlineImages = inlineSignatureImage(senderSignature, RFQ_SIGNATURE_CID, 'rfq-sender-signature');
  const itemLines = (Array.isArray(items) ? items : []).map((item) =>
    `${item.itemName || 'Requested item'} — ${item.quantity} ${item.unit || 'unit'}${item.description ? ` (${item.description})` : ''}`
  );
  const lines = [
    `Dear ${supplierName || 'Supplier'},`,
    `Hope Haven invites you to submit a quotation for requisition ${requisitionDisplayReference || 'your request'}.`,
    sender ? `Sent by: ${sender}` : '',
    title ? `Request: ${title}` : '',
    itemLines.length ? 'Requested items:' : '',
    ...itemLines,
    dueDate ? `Quotation deadline: ${dueDate}.` : 'Quotation deadline: as stated in the quotation document.',
    requiredBy ? `Required by: ${requiredBy}.` : '',
    instructions ? `Instructions to suppliers: ${instructions}` : '',
    terms ? `Terms and conditions: ${terms}` : '',
    notes ? `Additional information: ${notes}` : '',
    'Use the shared link below to open this RFQ. Enter your supplier name in the quotation form and submit your quotation.'
  ].filter(Boolean);
  const signatureHtml = (sender || inlineImages.length) ? `<div style="margin-top:22px;padding:16px 18px;border:1px solid #dbe4e2;border-radius:10px;background:#f8fbfa">
      <p style="margin:0 0 5px;font-size:10px;font-weight:bold;text-transform:uppercase;letter-spacing:.1em;color:#123d3a">Sent by</p>
      <p style="margin:0;font-size:14px;font-weight:bold;color:#172a39">${escapeHtml(sender || '—')}</p>
      ${inlineImages.length ? `<img src="cid:${RFQ_SIGNATURE_CID}" alt="Procurement signature" style="display:block;max-width:240px;max-height:80px;margin-top:10px" />` : ''}
    </div>` : '';
  return {
    subject: `Request for Quotation${requisitionDisplayReference ? ` ${requisitionDisplayReference}` : ''} · Hope Haven`,
    text: `${lines.join('\n\n')}\n\nView RFQ & Submit Quotation:\n${link}\n`,
    html: rfqEmailHtml({
      supplierName, requisitionDisplayReference, title, sender, dueDate, requiredBy,
      items, instructions, terms, notes, link, signatureHtml
    }),
    inlineImages
  };
}

export function buildPurchaseOrderReviewEmail({
  recipientName, recipientEmail, reference, supplier, deliveryDate, message = '', rawToken
}) {
  const link = purchaseOrderReviewLink(rawToken);
  const lines = [
    `Dear ${recipientName || 'Reviewer'},`,
    `You have been asked to review purchase order ${reference}.`,
    supplier ? `Supplier: ${supplier}.` : '',
    deliveryDate ? `Expected delivery date: ${deliveryDate}.` : '',
    message ? `Message from the sender: ${message}` : '',
    'Sign in with your registered account to open the secure review page and record your approval or rejection.'
  ].filter(Boolean);
  return {
    to: recipientEmail,
    subject: `Purchase order ${reference} awaiting your review · Hope Haven`,
    text: `${lines.join('\n\n')}\n\nView Purchase Order:\n${link}\n`,
    html: wrapHtml(`Purchase order ${reference} awaiting your review`, lines,
      { label: 'View Purchase Order', url: link },
      'This secure link is reserved for the named reviewer. Sign in with your registered account; do not forward the link.')
  };
}

export function buildEmergencyPaymentApprovalEmail({
  recipientName, recipientEmail, reference, title, amount, requestedDate,
  paymentMethod, momoIdentificationType, momoIdentificationValue, senderName, rawToken
}) {
  const link = emergencyPaymentApprovalLink(rawToken);
  const paymentMethodDetails = pettyCashPaymentMethodLabel({
    paymentMethod, momoIdentificationType, momoIdentificationValue
  });
  const lines = [
    `Dear ${recipientName || 'Reviewer'},`,
    `You have been asked to review emergency payment request ${reference}.`,
    `Title: ${title}.`,
    `Amount: ${amount} RWF.`,
    `Requested date: ${requestedDate}.`,
    `Payment method: ${paymentMethodDetails}.`,
    `Submitted by: ${senderName}.`,
    'Open the secure review page to approve or reject this request.'
  ].filter(Boolean);
  return {
    to: recipientEmail,
    subject: `Emergency payment request ${reference} awaits your approval · Hope Haven`,
    text: `${lines.join('\n\n')}\n\nReview and decide:\n${link}\n`,
    html: emergencyPaymentApprovalHtml({
      recipientName, reference, title, amount, requestedDate,
      paymentMethodDetails, senderName, link
    })
  };
}

export function buildEmergencyPaymentDecisionEmail({
  recipientName, recipientEmail, reference, title, decision, comment = '', reviewerName = 'the designated reviewer'
}) {
  const link = procurementWorkspaceLink();
  const lines = [
    `Dear ${recipientName || 'Sender'},`,
    `Emergency payment request ${reference} (${title}) was ${String(decision).toLowerCase()} by ${reviewerName}.`,
    comment ? `Decision comment: ${comment}` : '',
    'Open the Petty Cash workspace to view the updated request.'
  ].filter(Boolean);
  return {
    to: recipientEmail,
    subject: `Emergency payment request ${reference} ${String(decision).toLowerCase()} · Hope Haven`,
    text: `${lines.join('\n\n')}\n\nOpen workspace:\n${link}\n`,
    html: wrapHtml(`Emergency payment request ${reference} ${String(decision).toLowerCase()}`, lines,
      { label: 'Open Petty Cash Workspace', url: link })
  };
}

export function pettyCashPaymentMethodLabel({
  paymentMethod, momoIdentificationType, momoIdentificationValue, handoverDetails
}) {
  if (paymentMethod === 'MoMo') {
    if (momoIdentificationType === 'PHONE_NUMBER') return `MoMo sent to phone number ${momoIdentificationValue || 'not supplied'}`;
    if (momoIdentificationType === 'MOMO_CODE') return `MoMo code ${momoIdentificationValue || 'not supplied'}`;
    return 'MoMo';
  }
  if (paymentMethod === 'In hand') {
    return `In hand${handoverDetails ? ` — ${handoverDetails}` : ''}`;
  }
  return paymentMethod || 'Not recorded';
}

export function buildPettyCashPaymentConfirmationEmail({
  recipientName, recipientEmail, reference, paymentRequestReference, instructionReference,
  amount, currency = 'RWF', paymentDate, paymentMethod, momoIdentificationType,
  momoIdentificationValue, handoverDetails, recipient, senderName, rawToken, message = ''
}) {
  const link = pettyCashPaymentConfirmationLink(rawToken);
  const method = pettyCashPaymentMethodLabel({
    paymentMethod, momoIdentificationType, momoIdentificationValue, handoverDetails
  });
  const lines = [
    `Dear ${recipientName || 'Recipient'},`,
    `Petty Cash has recorded a payment for request ${paymentRequestReference}${reference ? ` (payment ${reference})` : ''}.`,
    `Amount: ${amount} ${currency}.`,
    `Payment date: ${paymentDate}.`,
    `Payment method: ${method}.`,
    recipient ? `Paid to: ${recipient}.` : '',
    instructionReference ? `Instruction: ${instructionReference}.` : '',
    `Recorded by: ${senderName}.`,
    message ? `Message from Petty Cash: ${message}` : '',
    'The payment is still pending. Open the secure form below to confirm or dispute it and leave a comment. Your decision is recorded in the system.'
  ].filter(Boolean);
  return {
    to: recipientEmail,
    subject: `Confirm your ${amount} ${currency} payment for ${paymentRequestReference} · Hope Haven`,
    text: `${lines.join('\n\n')}\n\nOpen confirmation form:\n${link}\n`,
    html: wrapHtml(`Confirm payment for ${paymentRequestReference}`, lines,
      { label: 'Open confirmation form', url: link },
      'This secure link is for the named recipient. Do not forward it.')
  };
}

export function buildPettyCashPaymentDecisionEmail({
  recipientName, recipientEmail, reference, paymentRequestReference, decision,
  comment = '', reviewerName = 'the recipient'
}) {
  const link = procurementWorkspaceLink();
  const lines = [
    `Dear ${recipientName || 'Petty Cash'},`,
    `The recipient ${String(decision).toLowerCase()} payment ${reference} for request ${paymentRequestReference}.`,
    comment ? `Comment: ${comment}` : '',
    `Reviewed by: ${reviewerName}.`,
    'Open the Petty Cash workspace to see the recorded decision.'
  ].filter(Boolean);
  return {
    to: recipientEmail,
    subject: `Payment ${reference} ${String(decision).toLowerCase()} by recipient · Hope Haven`,
    text: `${lines.join('\n\n')}\n\nOpen Petty Cash workspace:\n${link}\n`,
    html: wrapHtml(`Payment ${reference} ${String(decision).toLowerCase()}`, lines,
      { label: 'Open Petty Cash Workspace', url: link })
  };
}

export function buildPurchaseOrderDecisionEmail({
  recipientName, recipientEmail, reference, decision, comment = '', poNumber = reference, reviewerName = 'the designated reviewer'
}) {
  const link = procurementWorkspaceLink();
  const lines = [
    `Dear ${recipientName || 'Sender'},`,
    `Purchase order ${poNumber} (${reference}) has been ${String(decision).toLowerCase()} by ${reviewerName}.`,
    comment ? `Decision comment: ${comment}` : '',
    'Open the Procurement Processing workspace to see the updated approval status and full history.'
  ].filter(Boolean);
  return {
    to: recipientEmail,
    subject: `Purchase order ${poNumber} ${String(decision).toLowerCase()} · Hope Haven`,
    text: `${lines.join('\n\n')}\n\nOpen Procurement Processing:\n${link}\n`,
    html: wrapHtml(`Purchase order ${poNumber} ${String(decision).toLowerCase()}`, lines,
      { label: 'Open Procurement Processing', url: link },
      'This notification was sent to the registered sender of the purchase order.')
  };
}

export function buildMeetingInvitationEmail({
  recipientName, recipientEmail, title, agenda = '', organizerName,
  scheduledStart, durationMinutes, procurementLabel = '', joinLink,
  eventType = 'invitation'
}) {
  const cancelled = eventType === 'cancelled';
  const updated = eventType === 'updated';
  const resent = eventType === 'resent';
  const dateLabel = scheduledStart
    ? new Intl.DateTimeFormat('en-GB', {
      dateStyle: 'full', timeStyle: 'short', timeZone: 'UTC'
    }).format(new Date(scheduledStart))
    : 'Immediate meeting';
  const lines = [
    `Hello ${recipientName || 'colleague'},`,
    cancelled
      ? `${organizerName} cancelled this meeting.`
      : updated
        ? `${organizerName} updated the details for this meeting.`
        : resent
          ? `${organizerName} resent your internal procurement meeting invitation.`
          : `${organizerName} invited you to an internal procurement meeting.`,
    `Meeting: ${title}`,
    `Agenda: ${agenda || 'No agenda provided.'}`,
    `Organizer: ${organizerName}`,
    `Date and time (UTC): ${dateLabel}`,
    `Expected duration: ${durationMinutes} minutes`,
    procurementLabel ? `Related procurement reference: ${procurementLabel}` : '',
    cancelled ? '' : 'Sign in using the existing Procurement Management System account registered to this email address, then accept or decline the invitation before joining.',
    cancelled ? '' : 'The link is recipient-bound and is not an authentication credential. Access still requires signing in to the invited account.'
  ].filter(Boolean);
  return {
    to: recipientEmail,
    subject: cancelled
      ? `Meeting cancelled: ${title}`
      : updated
        ? `Updated invitation: ${title}`
        : 'You Are Invited to an Internal Procurement Meeting',
    text: `${lines.join('\n\n')}${joinLink && !cancelled ? `\n\nJoin Meeting:\n${joinLink}` : ''}\n`,
    html: wrapHtml(
      cancelled ? 'Meeting cancelled' : updated ? 'Meeting invitation updated' : resent ? 'Meeting invitation resent' : 'Meeting invitation',
      lines,
      joinLink && !cancelled ? { label: 'Join Meeting', url: joinLink } : null,
      'This invitation was sent to the registered email address of the named system user. Signing in as that user is required to respond or join.'
    )
  };
}

// Always awaited by callers. Never claims inbox delivery: SMTP only proves the
// provider accepted the message at the time of submission.
export async function sendEmail(message, override = null) {
  const recipient = normalizeEmail(message.to);
  if (!validEmail(recipient)) {
    return { ok: false, status: 'Failed', reason: 'invalid_recipient', error: { code: 'INVALID_RECIPIENT', message: 'The recipient email address is invalid.' } };
  }
  const config = emailConfigStatus();
  const smtpFailure = {
    ok: false,
    status: 'Failed',
    reason: 'not_configured',
    error: {
      code: 'EMAIL_NOT_CONFIGURED',
      message: `Email delivery is not configured. Missing environment variable(s): ${config.missing.join(', ')}.`
    }
  };
  if (!config.configured && !override) {
    // The connected Google mailbox is a fallback, not a hidden replacement for
    // an explicitly unconfigured provider. If it is not configured and connected
    // with Gmail send permission, report the missing SMTP variables to the UI.
    const googleStatus = await googleConnectionStatus();
    if (!googleStatus.configured || !googleStatus.connected || !googleStatus.googleSendEnabled) {
      return smtpFailure;
    }
    try {
      return await sendGoogleEmail(message);
    } catch (error) {
      if (error.code === 'INVALID_EMAIL_MESSAGE') {
        return { ok: false, status: 'Failed', reason: 'invalid_message', error: { code: 'INVALID_EMAIL_MESSAGE', message: error.message } };
      }
      if (error.status === 409 || error.status === 503) return smtpFailure;
      const sanitized = sanitizeEmailError(error);
      log('ERROR', `Google email failed (${sanitized.code}): ${sanitized.message}`);
      return { ok: false, status: 'Failed', reason: 'provider_error', error: sanitized };
    }
  }

  try {
    const transporter = getTransporter(override);
    const attachments = (Array.isArray(message.attachments) ? message.attachments : [])
      .filter((attachment) => Buffer.isBuffer(attachment?.content) && attachment.content.length)
      .map((attachment) => ({
        filename: String(attachment.filename || 'document').replace(/[\r\n]/g, '_'),
        contentType: String(attachment.contentType || 'application/octet-stream').replace(/[\r\n]/g, ''),
        content: attachment.content
      }));
    const inlineImages = (Array.isArray(message.inlineImages) ? message.inlineImages : [])
      .filter((image) => Buffer.isBuffer(image?.content) && image.content.length && image.cid)
      .map((image) => ({
        filename: String(image.filename || `${image.cid}.image`).replace(/[\r\n]/g, '_'),
        contentType: String(image.contentType || 'application/octet-stream').replace(/[\r\n]/g, ''),
        cid: String(image.cid).replace(/[^A-Za-z0-9@.-]/g, ''),
        content: image.content,
        inline: true
      }));
    const allAttachments = [...attachments, ...inlineImages];
    const info = await transporter.sendMail({
      from: { name: config.fromName, address: config.from },
      to: recipient,
      subject: message.subject,
      text: message.text,
      html: message.html,
      ...(allAttachments.length ? { attachments: allAttachments } : {})
    });
    const accepted = Array.isArray(info?.accepted) ? info.accepted.map(normalizeEmail) : [];
    const rejected = Array.isArray(info?.rejected) ? info.rejected.map(normalizeEmail) : [];
    if (!accepted.includes(recipient) || rejected.includes(recipient)) {
      return {
        ok: false,
        status: 'Failed',
        reason: 'provider_rejected_recipient',
        providerMessageId: info?.messageId || null,
        error: { code: 'PROVIDER_REJECTED', message: 'The email provider rejected this recipient.' }
      };
    }
    return {
      ok: true,
      status: 'Accepted by Email Provider',
      providerMessageId: info?.messageId || null,
      providerResponse: String(info?.response || '').slice(0, 240) || null,
      accepted: accepted.length ? 1 : 0,
      rejected: rejected.length
    };
  } catch (error) {
    const sanitized = sanitizeEmailError(error);
    log('ERROR', `Supplier email failed for ${recipient} (${sanitized.code}): ${sanitized.message}`);
    return { ok: false, status: 'Failed', reason: 'provider_error', error: sanitized };
  }
}
