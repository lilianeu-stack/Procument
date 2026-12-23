import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_PO_ATTACHMENT_BYTES, MAX_PO_ATTACHMENT_COUNT, MAX_PO_ATTACHMENT_TOTAL_BYTES,
  parsePurchaseOrderAttachments
} from '../src/lib/purchase-order-attachments.js';

const pdfAttachment = (fileData, fileName = 'support.pdf') => ({
  fileName,
  mimeType: 'application/pdf',
  data: fileData.toString('base64')
});

test('Purchase Order attachments are optional and retain validated file metadata', () => {
  assert.deepEqual(parsePurchaseOrderAttachments(undefined), []);
  const [attachment] = parsePurchaseOrderAttachments([
    pdfAttachment(Buffer.from('%PDF-1.7'), 'supporting document.pdf')
  ]);
  assert.equal(attachment.fileName, 'supporting document.pdf');
  assert.equal(attachment.mimeType, 'application/pdf');
  assert.equal(attachment.fileData.toString(), '%PDF-1.7');
});

test('Purchase Order attachments enforce count, type, per-file and aggregate limits', () => {
  assert.throws(() => parsePurchaseOrderAttachments(
    Array.from({ length: MAX_PO_ATTACHMENT_COUNT + 1 }, () => pdfAttachment(Buffer.from('x')))
  ), /no more than/);
  assert.throws(() => parsePurchaseOrderAttachments([{
    ...pdfAttachment(Buffer.from('x')),
    mimeType: 'application/x-executable'
  }]), /type or contents are invalid/);
  assert.throws(() => parsePurchaseOrderAttachments([
    pdfAttachment(Buffer.alloc(MAX_PO_ATTACHMENT_BYTES + 1))
  ]), /smaller than 5 MB/);
  assert.throws(() => parsePurchaseOrderAttachments([
    pdfAttachment(Buffer.alloc(4 * 1024 * 1024), 'first.pdf'),
    pdfAttachment(Buffer.alloc(MAX_PO_ATTACHMENT_TOTAL_BYTES - 4 * 1024 * 1024 + 1), 'second.pdf')
  ]), /total no more than 7 MB/);
});
