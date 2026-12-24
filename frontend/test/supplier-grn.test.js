import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const source = (path) => readFileSync(resolve(here, path), 'utf8');

test('Goods receipts page lists sent suppliers and opens a scoped Create GRN action', () => {
  const page = source('../src/pages/GoodsReceiptsPage.jsx');
  const form = source('../src/components/ui/SupplierGRNForm.jsx');
  const app = source('../src/App.jsx');
  const pageContent = source('../src/pages/PageContent.jsx');
  const workflows = source('../../backend/src/routes/workflows.js');
  const styles = source('../src/index.css');

  assert.match(page, /sentSuppliers = \[\]/);
  assert.match(page, /title="Sent suppliers"/);
  // Sent suppliers are listed in a table with their details and the Allow / Reject decision per purchase order.
  assert.match(page, /\['Supplier', 'Contact person', 'Telephone', 'Email', 'Address', 'Purchase order', 'Decision', 'Actions'\]/);
  assert.match(page, /supplierRows\(sentSuppliers\)\.map/);
  assert.match(page, /<X size=\{12\} aria-hidden="true" \/>Reject/);
  assert.doesNotMatch(page, /supplierButtonClass|xl:grid-cols-3/);
  assert.match(page, /onClick=\{\(\) => setSelectedSupplier\(supplier\)\}/);
  // The sheet is titled by its purpose; the supplier is named in the Supplier field only.
  assert.match(page, /title="Goods receiving"/);
  assert.match(page, /<DocumentTitle>GOODS RECEIVING<\/DocumentTitle>/);
  assert.doesNotMatch(page, /Decision reason/);
  assert.doesNotMatch(page, /Delivery status/);
  assert.doesNotMatch(page, /Outstanding/);
  assert.match(page, /onClick=\{\(\) => openSupplierGRN\(order\)\}/);
  assert.match(page, /onClick=\{\(\) => decide\(order, 'Allowed'\)\}/);
  assert.match(page, /onClick=\{\(\) => decide\(order, 'Denied'\)\}/);
  assert.match(page, /order\.grnDecision !== 'Allowed' \|\| !receivableLines\(order\)\.length/);
  assert.match(page, /<SupplierGRNForm/);
  assert.match(page, /onSubmit=\{onCreateSupplierGRN\}/);
  assert.match(pageContent, /onSupplierDecision=\{actions\.onSupplierDecision\}/);

  assert.match(form, /GOOD RECEIVED NOTE/);
  assert.match(form, /Receiving Department/);
  assert.match(form, /Supplied by/);
  assert.match(form, /\['Quantity', 'Unit', 'Description item received', 'Comment'\]/);
  assert.match(form, /<DocumentHeader meta=\{\[order\.reference, order\.departmentName, 'Goods receipt'\]\} \/>/);
  assert.match(form, /official-document business-document/);
  assert.match(form, /<table className="official-table">/);
  assert.match(form, /line\.unit \|\| 'unit'/);
  assert.match(styles, /\.official-header \{[\s\S]*?background: var\(--pims-document-teal\);/);
  assert.match(form, /Creating the note forwards it to the assigned Reviewer \(Supervisor\)/);
  assert.match(form, /deliveryStatus !== 'Rejected'/);
  assert.match(form, /purchaseOrderItemId: Number\(line\.purchaseOrderItemId\)/);
  assert.match(form, /quantity: Number\(line\.quantity\)/);
  assert.match(form, /comment: line\.comment/);

  assert.match(app, /api\('\/goods-receipts\/sent-suppliers'\)/);
  assert.match(app, /grnSuppliers: grnSuppliers\.sentSuppliers \|\| \[\]/);
  assert.match(app, /onCreateSupplierGRN: \(form\) => mutate\('\/goods-receipts\/from-supplier', form\)/);
  assert.match(workflows, /Assign an active Reviewer \(Supervisor\) to the requisition before creating this GRN/);
  assert.match(workflows, /signatureWorkflowStatus = 'Pending forwarding'/);
  assert.match(workflows, /if \(signatureWorkflowStatus === 'Pending forwarding'\)[\s\S]*?signature_workflow_status = 'Pending supervisor'[\s\S]*?createNotification\(\s*connection, order\.supervisorId/);
  assert.match(app, /mutate\('\/goods-receipts\/supplier-decision', \{ purchaseOrderId, decision, reason \}\)/);
  assert.match(pageContent, /sentSuppliers=\{data\.grnSuppliers\}/);
  assert.match(pageContent, /onCreateSupplierGRN=\{actions\.onCreateSupplierGRN\}/);
});

test('Reviewer Goods Received Note signing remains available in the Reviewer portal', () => {
  const app = source('../src/App.jsx');
  const reviewerPage = source('../src/components/portals/SupervisorGoodsReceipts.jsx');
  const procurementPage = source('../src/pages/GoodsReceiptsPage.jsx');
  const pageContent = source('../src/pages/PageContent.jsx');
  const workflows = source('../../backend/src/routes/workflows.js');
  const exports = source('../../backend/src/services/exports.js');

  assert.match(app, /getSupervisorGoodsReceipts: \(\) => api\('\/portal\/supervisor\/goods-receipts'\)/);
  assert.match(app, /signSupervisorGoodsReceipt: \(id, signature\) =>/);
  assert.match(app, /activePage === 'Good Received Notes'/);
  assert.match(reviewerPage, /portalApi\.getSupervisorGoodsReceipts\(\)/);
  assert.match(reviewerPage, /portalApi\.signSupervisorGoodsReceipt\(receipt\.id, signature\)/);
  assert.match(reviewerPage, /\{selectedReceipt && <Modal/);
  assert.match(reviewerPage, /<ViewButton onClick=\{\(\) => \{/);
  const listStart = reviewerPage.indexOf('receipts.map((receipt) => {');
  const listEnd = reviewerPage.indexOf(': <EmptyState>', listStart);
  assert.ok(listStart >= 0 && listEnd > listStart, 'receipt summaries should render in the list');
  assert.doesNotMatch(reviewerPage.slice(listStart, listEnd), /DocumentHeader|DocumentTitle|SignatureUpload/,
    'the full note and signature controls should appear only after choosing View');
  assert.match(reviewerPage, /<DocumentHeader meta=\{\[selectedReceipt\.reference, selectedReceipt\.receivingDepartment, 'Goods receipt'\]\} \/>/);
  assert.match(reviewerPage, /<DocumentTitle>GOOD RECEIVED NOTE<\/DocumentTitle>/);
  assert.match(reviewerPage, /\['Item', 'Quantity', 'Unit', 'Receiving remarks'\]/);
  assert.match(reviewerPage, /className="official-table"/);
  assert.match(reviewerPage, /item\.unit \|\| 'unit'/);
  assert.match(reviewerPage, /Pending for Reviewer signature/);
  assert.match(reviewerPage, /Pending for Procurement signature/);
  assert.match(app, /api\('\/goods-receipts\/pending-procurement-signatures'\)/);
  assert.match(app, /onSignProcurementGRN: \(id, signature\) =>/);
  assert.match(pageContent, /pendingProcurementSignatures=\{data\.pendingProcurementSignatures\}/);
  assert.match(pageContent, /onSignProcurementGRN=\{actions\.onSignProcurementGRN\}/);
  assert.match(procurementPage, /title="Good Received Notes awaiting Procurement signature"/);
  assert.match(procurementPage, /Pending for Procurement signature/);
  assert.match(procurementPage, /Sign as Received by and complete/);
  assert.match(procurementPage, /View completed Good Received Note \$\{signatureResult\.reference\}/);
  assert.match(procurementPage, /viewingCompletedReceipt && signatureResult && <Modal/);
  assert.match(procurementPage, /<DocumentSection title="Signatures">/);
  assert.match(procurementPage, /signatureResult\.verifiedSignature/);
  assert.match(procurementPage, /signatureResult\.receivedSignature/);
  assert.match(procurementPage, /receipt\.reviewerSignedAt \? dateTimeLabel/);
  assert.match(procurementPage, /receipt\.procurementSignedAt \? dateTimeLabel/);
  assert.match(procurementPage, /<DownloadButton type="goodsReceipt" id=\{signatureResult\.id\} \/>/);
  assert.doesNotMatch(procurementPage.split('{pendingProcurementSignatures.length ?')[0], /<DownloadButton/);
  assert.match(workflows, /g\.verified_signature AS verifiedSignature[\s\S]*?g\.supervisor_signed_at AS reviewerSignedAt[\s\S]*?g\.received_signature AS receivedSignature[\s\S]*?g\.procurement_signed_at AS procurementSignedAt/);
  assert.match(exports, /g\.supervisor_signed_at AS verifiedAt/);
  assert.match(exports, /g\.procurement_signed_at AS receivedAt/);
  assert.match(exports, /drawGoodsReceiptSignatureField/);
  assert.match(workflows, /Good Received Note signatures completed and the signed PDF was emailed to the supplier/);
  assert.doesNotMatch(procurementPage, /title="Ready to forward to Reviewer"/);
  assert.doesNotMatch(procurementPage, /title="Reviewer-signed notes"/);
});

test('GRN creation forwards it to the assigned Reviewer and migrates older waiting notes', () => {
  const form = source('../src/components/ui/SupplierGRNForm.jsx');
  const workflows = source('../../backend/src/routes/workflows.js');
  const db = source('../../backend/src/config/db.js');
  const reviewerPage = source('../src/components/portals/SupervisorGoodsReceipts.jsx');

  assert.match(form, /result\.signatureWorkflowStatus === 'Pending supervisor'/);
  assert.match(workflows, /Good Received Note recorded and forwarded to the Supervisor/);
  assert.match(workflows, /createNotification\(\s*connection, order\.supervisorId, 'Good Received Note awaiting your signature'/);
  assert.match(db, /forward-pending-good-received-notes-v1/);
  assert.match(reviewerPage, /portalApi\.getSupervisorGoodsReceipts\(\)/);
});

test('the GRN form reports supplier email delivery instead of silently closing', () => {
  const form = source('../src/components/ui/SupplierGRNForm.jsx');

  assert.match(form, /setResult\(response \|\| \{ message: 'Good Received Note recorded\.' \}\)/);
  assert.match(form, /result\.emailDelivery\?\.ok/);
  assert.match(form, /Emailed to \$\{result\.emailRecipient/);
  assert.match(form, /the email was not delivered/);
});

test('goods receipts page has no receipt register', () => {
  const page = source('../src/pages/GoodsReceiptsPage.jsx');
  assert.doesNotMatch(page, /Receipt register/);
  assert.doesNotMatch(page, /receipts\.map/);
  assert.doesNotMatch(page, /Items received/);
});
