import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildEmergencyPaymentApprovalEmail } from '../src/services/email.js';

test('emergency approval email presents a colored request summary and secure review form link', () => {
  process.env.APP_BASE_URL = 'https://procurement.example.test';
  const email = buildEmergencyPaymentApprovalEmail({
    recipientName: 'Alex Reviewer',
    recipientEmail: 'alex@example.test',
    reference: 'HHR/Finance/12/26/0001',
    title: 'Transport & supplies',
    amount: '30000.00',
    requestedDate: '2026-12-21',
    paymentMethod: 'MoMo',
    momoIdentificationType: 'PHONE_NUMBER',
    momoIdentificationValue: '+250780123456',
    senderName: 'Petty Cash',
    rawToken: 'secure-token'
  });

  assert.match(email.html, /background:#0f766e/);
  assert.match(email.html, /ACTION REQUIRED/);
  assert.match(email.html, /Transport &amp; supplies/);
  assert.match(email.html, /MoMo sent to phone number \+250780123456/);
  assert.match(email.html, /https:\/\/procurement\.example\.test\/emergency-payment-approval\/secure-token/);
  assert.match(email.text, /Payment method: MoMo sent to phone number \+250780123456/);
  assert.match(email.subject, /HHR\/Finance\/12\/26\/0001/);
  assert.doesNotMatch(email.text, /PCER-/);
});
