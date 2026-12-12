import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');

test('the archive form keeps the Document and Details sections and supports every type', () => {
  const form = source('../src/components/portals/ArchiveDocumentForm.jsx');
  assert.match(form, />Document</);
  assert.match(form, />Details</);
  for (const type of [
    'RFQ', 'Purchase Order (PO)', 'Supplier Response / Quotation', 'Recommendation',
    'Recommendation Justification / Reason', 'Goods / Supplies Delivery Document',
    'Service Document', 'Other Procurement Document'
  ]) {
    assert.ok(form.includes(type), `missing archive document type: ${type}`);
  }
  for (const field of ['rfqReference', 'poReference', 'supplierName', 'quotationReference',
    'recommendationTitle', 'relatedRecommendation', 'relatedPurchaseOrder', 'serviceDescription',
    'documentCategory']) {
    assert.ok(form.includes(field), `missing type-specific field: ${field}`);
  }
});

test('the archive form validates and manages multiple uploads before submission', () => {
  const form = source('../src/components/portals/ArchiveDocumentForm.jsx');
  assert.match(form, /accept="\.pdf,\.doc,\.docx,\.xls,\.xlsx,\.jpg,\.jpeg,\.png"/);
  assert.match(form, /multiple/);
  assert.match(form, /MAX_FILES = 5/);
  assert.match(form, /MAX_FILE_BYTES = 5 \* 1024 \* 1024/);
  assert.match(form, /ALLOWED_FILE_TYPES/);
  assert.match(form, /formatFileSize\(file\.size\)/);
  assert.match(form, /Remove/);
  assert.match(form, /filesToAttachments\(files\)/);
  assert.match(form, /method: 'POST'/);
  assert.match(form, /\/documents\/archive\/entries/);
  assert.match(form, /onSaved\?\.\(result\)/);
  assert.match(form, /onError\?\.\(message\)/);
});

test('existing procurement records can be linked without creating a second record', () => {
  const form = source('../src/components/portals/ArchiveDocumentForm.jsx');
  assert.match(form, /\/documents\/archive\/linkable/);
  assert.match(form, /relatedSourceKey: linked\?\.sourceKey/);
  assert.match(form, /relatedRecordId: linked\?\.recordId/);
  assert.match(form, /Link an existing procurement record/);
});

test('the archive page exposes the form and renders archived attachments', () => {
  const page = source('../src/components/portals/DocumentArchivePage.jsx');
  assert.match(page, /import ArchiveDocumentForm/);
  assert.match(page, /Archive Document/);
  assert.match(page, /<ArchiveDocumentForm/);
  assert.match(page, /Supporting attachments/);
  assert.match(page, /previewBinary\(path, attachment\.fileName\)/);
  assert.match(page, /downloadBinary\(path, attachment\.fileName\)/);
});
