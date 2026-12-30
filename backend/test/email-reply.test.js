import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildRequestedItemsEmail, extractReplyComment, findRequisitionReplyTag, replyTag
} from '../src/utils/email-reply.js';
import { buildRfqEmail } from '../src/services/email.js';

const token = 'a'.repeat(32);

test('reply tag links a reply to the correct requisition', () => {
  const tag = replyTag(42, token);
  const found = findRequisitionReplyTag(`Re: Requested items - PR-2026-F1 ${tag}`, `Reply tag: ${tag}`);
  assert.deepEqual(found, { requisitionId: 42, token });
  assert.equal(findRequisitionReplyTag('unrelated reply'), null);
});

test('recipient comment keeps typed text and removes quoted original email', () => {
  const body = [
    'Please deliver on Monday.',
    'We also need 2 extra units.',
    '',
    'On Tue, 24 Nov 2026, procurement wrote:',
    '> Request: PR-2026-F1',
    '> Requested items:',
    '> - PC 2 pieces x RWF 300.00',
    `> ${replyTag(42, token)}`
  ].join('\n');
  assert.equal(extractReplyComment(body), 'Please deliver on Monday.\nWe also need 2 extra units.');
});

test('requested items email contains a quantity form and reply instructions', () => {
  const email = buildRequestedItemsEmail({
    requisitionId: 42,
    reference: 'PR-2026-F1',
    title: 'IT office requirements',
    department: 'IT',
    requester: 'mugabo patrick',
    recipientPhone: '0781793232',
    message: 'Please confirm these quantities.',
    token,
    responseUrl: `http://localhost:5173/#/response?token=${token}`,
    items: [{
      itemName: 'PC',
      description: 'Desktop computer',
      quantity: 2,
      unit: 'pieces',
      estimatedUnitCost: 300,
      lineTotal: 600
    }]
  });

  assert.match(email.subject, /\[REQ:42:a{32}\]/);
  assert.match(email.text, /Department: IT/);
  assert.match(email.html, /Department/);
  assert.match(email.html, /IT/);
  assert.match(email.text, /Item \| Description \| Quantity/);
  assert.match(email.text, /PC \| Desktop computer \| 2 pieces/);
  assert.doesNotMatch(email.text, /Unit price|RWF 300\.00|RWF 600\.00|GRAND TOTAL/);
  assert.match(email.text, /ADD A COMMENT \/ RESPOND ONLINE/);
  assert.match(email.text, /http:\/\/localhost:5173\/#\/response\?token=a{32}/);
  assert.match(email.text, /TO ADD A COMMENT/);
  assert.match(email.html, /<th[^>]*>Quantity<\/th>/);
  assert.match(email.html, /2 pieces/);
  assert.doesNotMatch(email.html, /Unit price|RWF 300\.00|RWF 600\.00|Grand total/);
  assert.match(email.html, /href="http:\/\/localhost:5173\/#\/response\?token=a{32}"/);
  assert.match(email.html, /Add a comment \/ respond online/);
  assert.match(email.html, /To add a comment/);
  assert.match(email.html, /\[REQ:42:a{32}\]/);
});

test('requested items email carries the sender name and inline signature image', () => {
  const signature = `data:image/webp;base64,${Buffer.from('signature-bytes').toString('base64')}`;
  const email = buildRequestedItemsEmail({
    requisitionId: 42,
    reference: 'HHR/Finance/11/26/0003',
    title: 'IT office requirements',
    senderName: 'Jane Sender',
    senderSignature: signature,
    token,
    responseUrl: `https://public.example.test/response/${token}`,
    items: [{
      itemName: 'PC',
      quantity: 2,
      unit: 'pieces',
      estimatedUnitCost: 300,
      lineTotal: 600
    }]
  });

  assert.match(email.text, /Sent by: Jane Sender/);
  assert.match(email.html, /Sent by/);
  assert.match(email.html, /Jane Sender/);
  assert.doesNotMatch(email.html, /RWF 300\.00|RWF 600\.00|Unit price|Grand total/);
  assert.match(email.html, /src="cid:requisition-sender-signature"/);
  assert.equal(email.inlineImages.length, 1);
  assert.equal(email.inlineImages[0].cid, 'requisition-sender-signature');
  assert.equal(email.inlineImages[0].contentType, 'image/webp');
  assert.equal(email.inlineImages[0].content.toString('utf8'), 'signature-bytes');
  assert.doesNotMatch(email.html, /data:image/);
});

test('RFQ email uses the HHR requisition reference and no RFQ reference', () => {
  const signature = `data:image/webp;base64,${Buffer.from('rfq-signature-bytes').toString('base64')}`;
  const email = buildRfqEmail({
    supplierName: 'Test Supplier',
    requisitionDisplayReference: 'HHR/11/26/0002',
    title: 'IT office requirements',
    dueDate: 'Tue Dec 01 2026 16:01:00 GMT+0000',
    requiredBy: 'Mon Nov 30 2026 GMT+0000',
    items: [{ itemName: 'Laptop', quantity: 2, unit: 'unit', description: 'Core i5, 8GB RAM' }],
    senderName: 'Jane Procurement',
    senderSignature: signature,
    rawToken: 'v1.payload.signature'
  });

  assert.equal(email.subject, 'Request for Quotation HHR/11/26/0002 · Hope Haven');
  assert.match(email.text, /requisition HHR\/11\/26\/0002/);
  assert.doesNotMatch(email.text, /RFQ-2026/);
  assert.doesNotMatch(email.text, /PR-2026-F1/);
  assert.match(email.text, /Sent by: Jane Procurement/);
  assert.match(email.html, /Request for Quotation/);
  assert.match(email.html, /HHR\/11\/26\/0002/);
  assert.doesNotMatch(email.html, /RFQ reference/);
  assert.doesNotMatch(email.html, /RFQ-2026/);
  assert.doesNotMatch(email.html, /PR-2026-F1/);
  assert.match(email.html, /Requisition/);
  assert.match(email.html, /Quotation deadline/);
  assert.match(email.html, /Core i5, 8GB RAM/);
  assert.match(email.html, /View RFQ &amp; Submit Quotation/);
  assert.match(email.html, /Sent by/);
  assert.match(email.html, /Jane Procurement/);
  assert.equal(email.inlineImages.length, 0, 'the emailed RFQ must not attach the signature image');
  assert.doesNotMatch(email.html, /<img|data:image|cid:/);
  assert.doesNotMatch(email.text, /enter your supplier name/i);
  assert.match(email.html, /This secure link is for the named supplier/);
});

test('shared RFQ link email asks external suppliers to identify themselves without an image', () => {
  const signature = `data:image/webp;base64,${Buffer.from('rfq-signature-bytes').toString('base64')}`;
  const email = buildRfqEmail({
    supplierName: 'External Supplier',
    requisitionDisplayReference: 'HHR/11/26/0003',
    responseLink: 'https://example.test/supplier/rfq/shared/s1.payload.signature',
    senderName: 'Jane Procurement',
    senderSignature: signature
  });

  assert.equal(email.inlineImages.length, 0);
  assert.doesNotMatch(email.html, /<img|data:image|cid:/);
  assert.match(email.text, /enter your supplier name in the quotation form/i);
  assert.match(email.html, /Enter your supplier name in the quotation form/);
});

test('supplier form email reuses the requisition item table and secure supplier link', () => {
  const email = buildRequestedItemsEmail({
    requisitionId: 42,
    reference: 'RFQ-1',
    title: 'IT office requirements',
    items: [{
      itemName: 'PC',
      description: 'Desktop computer',
      quantity: 2,
      unit: 'pieces',
      estimatedUnitCost: 300,
      lineTotal: 600
    }],
    token,
    subject: 'Requested items - RFQ-1',
    greeting: 'Dear Test Supplier,',
    details: [
      ['RFQ', 'RFQ-1'],
      ['Requisition', 'PR-2026-F1'],
      ['Supplier', 'Test Supplier']
    ],
    responseUrl: 'http://localhost:5173/#/supplier/RFQ?token=v1.test.token',
    responseLabel: 'View request and respond',
    responseIntro: 'Open this secure link to review the request and submit your response',
    responseHelp: 'Your response is visible to Procurement only.',
    instructionsTitle: 'To respond',
    instructionsText: 'Open the secure link above, review the requested items and submit your quotation.',
    includeReplyTag: false
  });

  assert.equal(email.subject, 'Requested items - RFQ-1');
  assert.match(email.text, /Item \| Description \| Quantity/);
  assert.match(email.text, /PC \| Desktop computer \| 2 pieces/);
  assert.doesNotMatch(email.text, /Unit price|RWF 300\.00|RWF 600\.00|GRAND TOTAL/);
  assert.match(email.text, /VIEW REQUEST AND RESPOND/);
  assert.match(email.text, /#\/supplier\/RFQ\?token=v1\.test\.token/);
  assert.doesNotMatch(email.text, /\[REQ:42:a{32}\]/);
  assert.doesNotMatch(email.text, /Request for Quotation/);
  assert.match(email.html, /<th[^>]*>Quantity<\/th>/);
  assert.match(email.html, /View request and respond/);
  assert.match(email.html, /#\/supplier\/RFQ\?token=v1\.test\.token/);
  assert.doesNotMatch(email.html, /\[REQ:42:a{32}\]/);
});

test('supplier RFQ email and public payload never expose the department', () => {
  const emailSource = readFileSync(new URL('../src/services/email.js', import.meta.url), 'utf8');
  const supplierRoute = readFileSync(new URL('../src/routes/supplier.js', import.meta.url), 'utf8');
  const requestRoute = readFileSync(new URL('../src/routes/request-response.js', import.meta.url), 'utf8');

  assert.doesNotMatch(emailSource, /department/i);
  assert.doesNotMatch(supplierRoute, /\bdepartment\b/i);
  assert.match(requestRoute, /d\.name AS department/);
});
