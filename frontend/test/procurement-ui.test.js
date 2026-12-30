import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ROLE_NAVIGATION } from '../src/utils/roleNavigation.js';
import { canAccessPage } from '../src/utils/access.js';

function source(path) {
  return readFileSync(new URL(path, import.meta.url), 'utf8');
}

test('HOD dashboard shows three requested totals and a Finance versus Procurement column chart', () => {
  const workspace = source('../src/components/portals/PaymentWorkspace.jsx');
  const hodCardsStart = workspace.indexOf("['Total Requests Received'", workspace.indexOf(': hod'));
  const pettyCashCardsStart = workspace.indexOf("['Total Requests from Finance'", hodCardsStart);
  const hodCards = workspace.slice(hodCardsStart, pettyCashCardsStart);
  assert.match(hodCards, /Total Requests Received', stats\.total/);
  assert.match(hodCards, /Total Requests Pending', stats\.pending/);
  assert.match(hodCards, /Total Requests Accepted \(Completed\)/);
  assert.equal((hodCards.match(/\['Total /g) || []).length, 3);
  assert.match(workspace, /title="Requests sent by destination" columns=/);
  assert.match(workspace, /Sent to Finance/);
  assert.match(workspace, /Sent to Procurement/);
});

test('Finance dashboard includes a department request column chart', () => {
  const workspace = source('../src/components/portals/PaymentWorkspace.jsx');
  assert.match(workspace, /finance && <ColumnChart title="Requests made by departments"/);
  assert.match(workspace, /summary\?\.requestsByDepartment \|\| \[\]/);
  assert.match(workspace, /label: request\.department/);
  assert.match(workspace, /value: Number\(request\.total\) \|\| 0/);
  assert.match(workspace, /Total Requests Received', stats\.total/);
  assert.match(workspace, /Total Requests Pending', stats\.pending/);
  assert.match(workspace, /Total Requests Accepted \(Completed\)', Number\(stats\.approved/);
  assert.match(workspace, /finance \|\| hod \? 'xl:grid-cols-3'/);
});

test('Petty Cash dashboard shows three request totals and completed payments by department', () => {
  const workspace = source('../src/components/portals/PaymentWorkspace.jsx');
  const pettyCashCardsStart = workspace.indexOf("['Total Requests from Finance'");
  const pettyCashCardsEnd = workspace.indexOf('];', pettyCashCardsStart);
  const pettyCashCards = workspace.slice(pettyCashCardsStart, pettyCashCardsEnd);
  assert.match(pettyCashCards, /Total Requests from Finance', stats\.total/);
  assert.match(pettyCashCards, /Pending Requests', stats\.pending/);
  assert.match(pettyCashCards, /Completed Requests', stats\.completed/);
  assert.equal((pettyCashCards.match(/\['/g) || []).length, 3);
  assert.match(workspace, /title="Completed payments by department"/);
  assert.match(workspace, /summary\?\.paymentComparisonByDepartment \|\| \[\]/);
  assert.match(workspace, /label: 'Finance payment'/);
  assert.match(workspace, /label: 'Emergency payment'/);
  assert.match(workspace, /\(finance \|\| hod\) && <div className="flex flex-wrap gap-2">/);
});

test('App imports the combined dashboard it renders for multi-role users', () => {
  const app = source('../src/App.jsx');

  assert.match(app, /import CombinedDashboard from '\.\/components\/portals\/CombinedDashboard\.jsx'/);
  assert.match(app, /portalContent = <CombinedDashboard/);
});

test('procurement workflow keeps only the request summary and Create RFQ action', () => {
  const workflow = source('../src/components/portals/ProcurementProcessingPage.jsx');
  const rfqEmail = source('../../backend/src/services/rfq-email.js');
  assert.match(workflow, /Create RFQ/);
  assert.match(workflow, /className=\{`\$\{primaryButtonClass\(\)\} ml-auto`\}/);
  assert.match(workflow, /<RFQForm/);
  assert.match(workflow, /department=\{request\.department \|\| ''\}/);
  assert.doesNotMatch(workflow, /<RfqsPage/);
  assert.doesNotMatch(workflow, /<PurchaseOrdersPage/);
  assert.doesNotMatch(workflow, /role="tablist"/);
  assert.doesNotMatch(workflow, /Request for quotations/);
  assert.match(workflow, /Requested items/);
  assert.match(workflow, /Description/);
  assert.match(workflow, /Quantity/);
  assert.match(workflow, /Shared RFQ supplier submission link/);
  assert.match(workflow, /Share this single link with all invited suppliers/);
  assert.match(workflow, /createRfqSharedLink/);
  assert.match(workflow, /publicLinkUnavailable/);
  assert.match(workflow, /Copy link/);
  assert.match(workflow, /emailDelivery\?\.responseLink/);
  assert.match(rfqEmail, /summary\.responseLink = responseLink/);
  assert.doesNotMatch(workflow, /Official purchase order link|createPurchaseOrderShareLink/);
  assert.doesNotMatch(workflow, /Unit cost|Total amount/);
});

test('procurement request breadcrumbs stay in the top header across list and processing views', () => {
  const workflow = source('../src/components/portals/ProcurementProcessingPage.jsx');
  const documentView = source('../src/components/portals/ProcurementDocumentView.jsx');
  const breadcrumbs = source('../src/components/ui/Breadcrumbs.jsx');
  const breadcrumbHook = source('../src/components/layout/useHeaderBreadcrumbs.js');
  const app = source('../src/App.jsx');
  const layout = source('../src/components/layout/AppLayout.jsx');
  const portalLayout = source('../src/components/portals/PortalLayout.jsx');
  const sharedHeader = source('../src/components/portals/SharedHeader.jsx');
  const pageContent = source('../src/pages/PageContent.jsx');
  const topbar = source('../src/components/layout/Topbar.jsx');

  assert.match(breadcrumbs, /<nav aria-label="Breadcrumb"/);
  assert.match(breadcrumbs, /if \(registry && !inHeader\) return null/);
  assert.match(breadcrumbHook, /label: dashboardLabel/);
  assert.match(breadcrumbHook, /onClick: \(\) => onNavigate\(dashboardPage\)/);
  assert.match(layout, /HeaderBreadcrumbContext\.Provider/);
  assert.match(portalLayout, /useHeaderBreadcrumbs/);
  assert.match(sharedHeader, /<Breadcrumbs items=\{headerBreadcrumbs\} wrap=\{false\} inHeader/);
  assert.match(app, /headerBreadcrumbs = isProcessingPage \|\| isReceivedRequestsPage/);
  assert.match(app, /label: 'Dashboard', onClick: \(\) => go\('admin', 'Overview'\)/);
  assert.match(app, /label: 'Request received'/);
  assert.match(app, /onRequestReferenceChange=\{onRequestReferenceChange\}/);
  assert.match(pageContent, /onReferenceChange=\{onRequestReferenceChange\}/);
  assert.match(workflow, /onReferenceChange\(validRequestId \? requestId : '', request \? requisitionDisplayReference\(request\) : ''\)/);
  assert.match(documentView, /onReferenceChange\(id, request \? requisitionDisplayReference\(request\) : ''\)/);
  assert.match(topbar, /<Breadcrumbs items=\{headerBreadcrumbs\} wrap=\{false\} inHeader/);
  assert.match(workflow, /navigate\(RECEIVED_REQUESTS_PAGE,/);
  assert.match(workflow, /navigate\(RECEIVED_REQUESTS_PAGE, validRequestId \? \{ view: requestId \} : \{\}\)/);
  assert.match(breadcrumbs, /aria-current=\{index === items\.length - 1 \? 'page' : undefined\}/);
  assert.match(app, /label: 'Continue processing'/);
  assert.doesNotMatch(documentView, /<Breadcrumbs/);
  assert.doesNotMatch(workflow, /Back to request document|Back to Received Requests/);
  assert.doesNotMatch(workflow, /<Breadcrumbs/);
});

test('Purchase orders lists every order in one table with status tabs instead of recommendation cards', () => {
  const app = source('../src/App.jsx');
  const pageContent = source('../src/pages/PageContent.jsx');
  const purchaseOrders = source('../src/pages/PurchaseOrdersPage.jsx');

  assert.match(app, /onLoadCommitteeRecommendations: \(\) => api\('\/committee-recommendations'\)/);
  assert.match(pageContent, /suppliers=\{data\.suppliers\}/);
  assert.match(pageContent, /onLoadCommitteeRecommendations=\{actions\.onLoadCommitteeRecommendations\}/);
  assert.match(pageContent, /sendPurchaseOrderToSupplier=\{actions\.sendPurchaseOrderToSupplier\}/);
  // The recommendation cards and their popup are gone; recommendations still
  // feed the Create PO form.
  assert.doesNotMatch(purchaseOrders, /Recommended suppliers<\/h3>|RecommendedSupplierDetail|recommendationDetail/);
  assert.match(purchaseOrders, /optgroup label="Procurement recommendations"/);
  // Only recommendations accepted by at least half of the committee (the
  // backend flags them ready) are offered, with the tally in the label.
  assert.match(purchaseOrders, /\.filter\(\(entry\) => entry\.readyForPurchaseOrder !== false\)/);
  assert.match(purchaseOrders, /Recommended: \{rfq\.selectedSupplier\}\{committeeTallyLabel\(rfq\.__recommendation\)\}/);
  assert.match(purchaseOrders, /Committee: \$\{Number\(recommendation\.committeeAccepted \|\| 0\)\} of \$\{total\} accepted/);
  assert.match(purchaseOrders, /\['Pending approval', \['Pending approval'\]\],\s*\['Approved', \['Approved', 'Partially received'\]\],\s*\['Completed', \['Received'\]\],\s*\['Rejected', \['Rejected'\]\]/);
  assert.match(purchaseOrders, /<select value=\{statusTab\} onChange=\{\(event\) => setStatusTab\(event\.target\.value\)\}/);
  assert.doesNotMatch(purchaseOrders, /role="tablist"/);

  assert.match(purchaseOrders, /const pending = \(order\) => \(order\.status === 'Pending approval' \? 0 : 1\);/);
  assert.match(purchaseOrders, /supplierId: Number\(selectedRfq\.__supplierId\)/);
  assert.doesNotMatch(purchaseOrders, /<Plus size=\{15\} \/>Create PO/);
});


test('official purchase order follows the supplied template and requires image signatures', () => {
  const documentSource = source('../src/components/documents/PurchaseOrderDocument.jsx');
  const purchaseOrders = source('../src/pages/PurchaseOrdersPage.jsx');
  const approvalPage = source('../src/components/portals/PurchaseOrderApprovalPage.jsx');
  const app = source('../src/App.jsx');
  const pageContent = source('../src/pages/PageContent.jsx');

  assert.match(documentSource, /Supplier Contact:/);
  assert.doesNotMatch(documentSource, /Payment Modalities:/);
  assert.match(documentSource, /Please furnish this office the following articles/);
  assert.match(documentSource, /Item No\./);
  assert.doesNotMatch(documentSource, /Unit Price|Total Price|Total Amount|Rwandan Francs/);
  assert.match(documentSource, /failure to make the full delivery/);
  assert.match(documentSource, /Sincerely Yours,/);
  assert.match(documentSource, /SignatureLine/);
  assert.match(documentSource, /: <SignatureLine label="Prepared By:" name=\{order\.preparedBy\} signature=\{order\.preparedSignature\} \/>/);
  assert.match(documentSource, /approvedSignature\s*\? <SignatureLine label="Approved By:" name=\{order\.approvedBy\}/);
  assert.doesNotMatch(purchaseOrders, /SignatureUpload|Official signatures|Approval request ·|Revoke link/);
  assert.doesNotMatch(purchaseOrders, /<Pencil size=\{1[24]\} \/>Edit|'Type', 'Items'/);
  assert.match(purchaseOrders, /signature saved on your Profile page/);
  assert.match(purchaseOrders, /Supplier Email/);
  assert.match(purchaseOrders, /Supplier Phone/);
  assert.match(purchaseOrders, /rfq\?\.selectedSupplierEmail/);
  assert.match(purchaseOrders, /rfq\?\.selectedSupplierPhone/);
  assert.match(purchaseOrders, /supplierEmail: entry\.supplierEmail/);
  assert.match(purchaseOrders, /supplierPhone: entry\.supplierPhone/);
  assert.match(purchaseOrders, /onSaveSignatures/);
  assert.match(approvalPage, /Upload the Approved by signature image before approving\./);
  assert.match(approvalPage, /signature: approvedSignature/);
  assert.match(app, /savePurchaseOrderSignatures: \(id, form\) => mutate\(`\/purchase-orders\/\$\{id\}\/signatures`, form, 'PATCH'\)/);
  assert.match(pageContent, /onSaveSignatures=\{actions\.savePurchaseOrderSignatures\}/);
});

test('official purchase order document uses the supplied design palette with large signatures', () => {
  const documentSource = source('../src/components/documents/PurchaseOrderDocument.jsx');
  const css = source('../src/index.css');

  assert.match(documentSource, /src="\/procurement-logo\.png"/);
  assert.match(documentSource, /<strong>HOPE HAVEN<\/strong>/);
  assert.match(css, /--pims-document-page:\s*#F4F7F6/);
  assert.match(css, /--pims-document-teal:\s*#123D3A/);
  assert.match(css, /\.official-header \{[\s\S]*?background:\s*var\(--pims-document-teal\)/);
  assert.match(css, /\.official-header,[\s\S]*?\.official-header \* \{[\s\S]*?color:\s*#FFFFFF\s*!important/);

  const signatureRule = /\.official-po-signature-image img \{([^}]*)\}/.exec(css);
  assert.ok(signatureRule, 'the purchase-order signature image rule should exist');
  assert.match(signatureRule[1], /height:\s*56px/);

  const fieldRule = /\.official-po-field \{([^}]*)\}/.exec(css);
  assert.ok(fieldRule, 'the purchase-order field rule should exist');
  assert.doesNotMatch(fieldRule[1], /border-bottom/);

  const valueRule = /\.official-po-field \.official-value \{([^}]*)\}/.exec(css);
  assert.ok(valueRule, 'the purchase-order value rule should exist');
  assert.doesNotMatch(valueRule[1], /border-bottom/);
});

test('create purchase order uses supplier-entered quotation lines without a financial summary', () => {
  const purchaseOrders = source('../src/pages/PurchaseOrdersPage.jsx');
  const pageContent = source('../src/pages/PageContent.jsx');

  assert.ok(!purchaseOrders.includes('Financial Summary'));
  assert.ok(purchaseOrders.includes('function supplierQuoteLines(items)'));
  assert.ok(purchaseOrders.includes('initialItems={poSelection?.items || linkedRecommendation?.items || []}'));

  assert.ok(purchaseOrders.includes('onLoadQuotes={onLoadQuotes}'));
  assert.ok(pageContent.includes('onLoadQuotes={actions.onLoadQuotes}'));
});

test('optional PO supporting documents can be reviewed, removed and emailed to the supplier', () => {
  const purchaseOrders = source('../src/pages/PurchaseOrdersPage.jsx');
  const createRoute = source('../../backend/src/routes/workflows.js');
  const emailRoute = source('../../backend/src/routes/purchase-order-pricing.js');

  assert.match(purchaseOrders, /Supplier attachments.*optional/);
  assert.match(purchaseOrders, /filesToAttachments\(selectedAttachments\)/);
  assert.match(purchaseOrders, /onClick=\{\(\) => reviewAttachment\(file\)\}/);
  assert.match(purchaseOrders, /Remove/);
  assert.match(createRoute, /parsePurchaseOrderAttachments\(req\.body\.attachments\)/);
  assert.match(createRoute, /INSERT INTO purchase_order_attachments/);
  assert.match(emailRoute, /FROM purchase_order_attachments/);
  assert.match(emailRoute, /content: attachment\.fileData/);
});

test('individual user permissions can be added, removed and refreshed into the account', () => {
  const usersPage = source('../src/pages/AdminPages.jsx');
  const pageContent = source('../src/pages/PageContent.jsx');
  const app = source('../src/App.jsx');
  const adminRoutes = source('../../backend/src/routes/admin.js');

  assert.match(usersPage, /Manage direct permissions/);
  assert.match(usersPage, /Save direct permissions/);
  assert.match(usersPage, /await onSave\(person\.id, selectedSlugs\)/);
  assert.match(pageContent, /onUpdateUserPermissions=\{actions\.onUpdateUserPermissions\}/);
  assert.match(app, /api\('\/admin\/rbac\/users\/permissions'\)/);
  assert.match(app, /mutate\(`\/admin\/rbac\/users\/\$\{id\}\/permissions`/);
  assert.match(adminRoutes, /router\.get\('\/rbac\/users\/permissions', allowPermission\('manage', 'Users'\)/);
});

test('purchase order supplier action emails the saved signed PO directly', () => {
  const app = source('../src/App.jsx');
  const pageContent = source('../src/pages/PageContent.jsx');
  const purchaseOrders = source('../src/pages/PurchaseOrdersPage.jsx');

  assert.ok(app.includes('sendPurchaseOrderToSupplier: (id, form = {}) => mutate(`/purchase-orders/${id}/send-to-supplier`, form)'));
  assert.ok(pageContent.includes('sendPurchaseOrderToSupplier={actions.sendPurchaseOrderToSupplier}'));
  assert.ok(pageContent.includes('sendPurchaseOrderToSuppliers={actions.sendPurchaseOrderToSuppliers}'));
  assert.ok(purchaseOrders.includes('async function sendOfficialPurchaseOrder(order, payload = {})'));
  assert.ok(purchaseOrders.includes('await sendPurchaseOrderToSupplier(id, payload)'));
  assert.ok(purchaseOrders.includes('async function emailPurchaseOrder(order)'));
  assert.ok(!purchaseOrders.includes('Send to Supplier'));
  assert.ok(!purchaseOrders.includes('<Plus size={15} />Create PO'));
  assert.ok(purchaseOrders.includes('Save & Send PO'));

  // Link generation remains available for Procurement, while the direct PO
  // send action uses the official Purchase Order email workflow.
  assert.ok(purchaseOrders.includes('SupplierSelectionModal'));
  assert.ok(!purchaseOrders.includes('__sendToSuppliers'));
});

test('purchase order delivery handoff records receiving details and assigned Stock Keeper', () => {
  const app = source('../src/App.jsx');
  const pageContent = source('../src/pages/PageContent.jsx');
  const purchaseOrders = source('../src/pages/PurchaseOrdersPage.jsx');

  assert.match(app, /getPurchaseOrderStockKeepers: \(id\) => api\(`\/purchase-orders\/\$\{id\}\/stock-keepers`\)/);
  assert.match(pageContent, /getPurchaseOrderStockKeepers=\{actions\.getPurchaseOrderStockKeepers\}/);
  assert.match(purchaseOrders, /Expected delivery date/);
  assert.match(purchaseOrders, /Delivery location \/ receiving store/);
  assert.match(purchaseOrders, /Assigned Stock Keeper/);
  assert.match(purchaseOrders, /Procurement remarks/);
  assert.match(purchaseOrders, /itemCategories:/);
  assert.match(purchaseOrders, /Purchase order handoff submitted/);
  assert.doesNotMatch(purchaseOrders, /Official purchase order link|generatePurchaseOrderShareLink/);
});

test('supplier pricing request blocks a past submission deadline before sending', () => {
  const modal = source('../src/components/portals/SupplierSelectionModal.jsx');

  assert.match(modal, /const TODAY = toDateInputValue\(\)/);
  assert.match(modal, /deadline && deadline < TODAY/);
  assert.match(modal, /min=\{TODAY\}/);
});

test('supplier pricing form opens with prefilled prices and only a comments input', () => {
  const pricing = source('../src/components/portals/SupplierPricingPage.jsx');

  // Prices already set on the purchase order seed the editable form and totals.
  assert.match(pricing, /const quoted = new Map\(\(response\?\.items \|\| \[\]\)/);
  assert.match(pricing, /const price = quoted\.get\(id\)\?\.unitPrice/);
  assert.match(pricing, /return \{ items: prices, comments: response\?\.comments \|\| '' \};/);
  assert.match(pricing, /calculateSupplierTotals\(quotedItems, vatRate, 0\)/);

  // Only a single Comments card remains; the extra quotation fields are gone.
  assert.match(pricing, /<PageCard title="Comments" description="Add any notes for Procurement about your prices\.">/);
  assert.match(pricing, /<label className="block text-xs font-bold">Comments/);
  for (const removed of [
    'Currency', 'Other charges', 'Delivery lead time', 'Quotation validity period',
    'Your Quotation', 'Your subtotal', 'Pricing comments',
    'Technical / commercial remarks', 'validity period and your delivery lead time'
  ]) {
    assert.ok(!pricing.includes(removed), `supplier pricing form still renders ${removed}`);
  }
});

test('supplier pricing form shows the created official purchase order with signatures', () => {
  const pricing = source('../src/components/portals/SupplierPricingPage.jsx');

  assert.match(pricing, /import PurchaseOrderDocument from '..\/documents\/PurchaseOrderDocument\.jsx';/);
  assert.match(pricing, /Official purchase order · \$\{request\.purchaseOrder\.reference/);
  assert.match(pricing, /<PurchaseOrderDocument order=\{request\.purchaseOrder\} \/>/);
  assert.match(pricing, /The purchase order created by Procurement, including the official signatures\./);
  assert.doesNotMatch(pricing, /<PageCard title="Supplier Information"/);
});

test('supplier pricing form loads once and allows a single submission', () => {
  const pricing = source('../src/components/portals/SupplierPricingPage.jsx');

  assert.match(pricing, /useRef, useState/);
  assert.match(pricing, /const loadedTokenRef = useRef\(null\)/);
  assert.match(pricing, /if \(!force && loadedTokenRef\.current === token\) return;/);
  assert.match(pricing, /onRetry=\{\(\) => load\(true\)\}/);

  assert.match(pricing, /const submitAttemptedRef = useRef\(false\)/);
  assert.match(pricing, /if \(submitAttemptedRef\.current \|\| busy \|\| locked\) return;/);
  assert.match(pricing, /submitAttemptedRef\.current = true;/);
  assert.match(pricing, /if \(exception\?\.status === 409\) setLocked\(true\);/);
  assert.match(pricing, /disabled=\{busy \|\| !submitConfirmed\}/);
});

test('RFQ form has only start/deadline dates and a searchable multi-supplier dropdown', () => {
  const rfqs = source('../src/pages/RfqsPage.jsx');
  const app = source('../src/App.jsx');
  const pageContent = source('../src/pages/PageContent.jsx');
  const purchaseOrders = source('../src/pages/PurchaseOrdersPage.jsx');
  assert.match(rfqs, /Send date/);
  assert.match(rfqs, /Start date/);
  assert.match(rfqs, /End date \(deadline\)/);
  assert.match(rfqs, /type="datetime-local" step="60"/);
  assert.match(rfqs, /Department \(Procurement only\)/);
  assert.match(rfqs, /rfqDepartment = department/);
  assert.match(rfqs, /Suppliers will not see the department on the RFQ form/);
  assert.match(rfqs, /Search suppliers by name or email/);
  assert.match(rfqs, /supplier\$\{selected\.length === 1 \? '' : 's'\} selected/);
  assert.match(rfqs, /No suppliers found/);
  assert.match(rfqs, /Message to suppliers/);
  assert.match(rfqs, /<textarea rows="3"/);
  assert.match(rfqs, /Supplier responses/);
  assert.match(rfqs, /value="responded">Supplier responded/);
  assert.match(rfqs, /value="awaiting">Awaiting response/);
  assert.match(rfqs, /View responses \(\$\{rfq\.responses\.length\}\)/);
  assert.match(rfqs, /Send to Committee/);
  assert.match(rfqs, /View Commit Results/);
  assert.match(rfqs, /<ViewButton onClick=\{viewCommitteeResults\}[\s\S]*?View Commit Results<\/ViewButton>/);
  assert.match(rfqs, /disabled=\{!selectedRfq \|\| committeeBusy\}/);
  assert.match(rfqs, /function viewCommitteeResults\(\)[\s\S]*?viewQuotes\(selectedRfq\)/);
  assert.match(rfqs, /onSendToCommittee\(payload\)/);
  assert.match(rfqs, /Select all RFQs with supplier responses shown/);
  assert.match(rfqs, /Select \$\{rfq\.reference\} for Procurement Committee/);
  assert.doesNotMatch(rfqs, /onSendToCommittee\(rfq\.id\)/);
  assert.match(app, /onSendRfqToCommittee: \(payload\) => mutate\('\/rfqs\/send-to-committee', payload\)/);
  assert.match(app, /onPreviewCommittee: \(rfqIds\) => api\(`\/rfqs\/committee-preview\?rfqIds=\$\{rfqIds\.map\(encodeURIComponent\)\.join\(','\)\}`\)/);
  assert.match(app, /onLoadCommitteeReviews: \(rfqId\) => api\(`\/rfqs\/\$\{rfqId\}\/committee-reviews`\)/);
  assert.match(pageContent, /onSendToCommittee=\{actions\.onSendRfqToCommittee\}/);
  assert.match(pageContent, /onPreviewCommittee=\{actions\.onPreviewCommittee\}/);
  assert.match(pageContent, /onLoadCommitteeReviews=\{actions\.onLoadCommitteeReviews\}/);
  assert.doesNotMatch(rfqs, /Create a PO for supplier/);
  assert.doesNotMatch(rfqs, /selectedRfqHasPurchaseOrder/);
  assert.match(purchaseOrders, /export function OrderForm/);
  assert.match(rfqs, /Invitation sent to suppliers/);
  assert.match(rfqs, /quote\.supplierEmail/);
  assert.match(rfqs, /quote\.items\.map/);
  assert.match(rfqs, /space-y-3/);
  assert.match(rfqs, /max-h-44/);
  assert.doesNotMatch(rfqs, /min-h-\[80vh\]/);
  assert.doesNotMatch(rfqs, /mt-auto/);
  assert.doesNotMatch(rfqs, /Approved requisition/);
});

test('Send to Committee previews recipient content and stores one decision per link', () => {
  const rfqs = source('../src/pages/RfqsPage.jsx');
  const modal = source('../src/pages/CommitteeReviewModal.jsx');
  const form = source('../src/components/portals/CommitteeReviewPage.jsx');
  const app = source('../src/App.jsx');

  assert.match(rfqs, /openCommitteeReview/);
  assert.match(rfqs, /onSendToCommittee\(payload\)/);
  assert.match(modal, /userIds: selectedMembers/);
  assert.match(modal, /Select at least one committee member/);
  assert.match(modal, /Active Committee Member accounts in Finance/);
  assert.match(modal, /Message from Procurement/);
  assert.match(modal, /Accept/);
  assert.match(modal, /Deny/);
  assert.match(modal, /Recommended supplier/);
  assert.match(modal, /Reason for recommendation/);
  assert.doesNotMatch(modal, /Your comment to the Committee/);
  assert.doesNotMatch(modal, /Delivery/);
  assert.match(form, /\/committee-review\/\$\{encodeURIComponent\(token\)\}/);
  assert.match(form, /\/committee-review\/\$\{encodeURIComponent\(token\)\}\/decisions/);
  assert.match(form, /Message from Procurement/);
  assert.match(form, /Recommended supplier/);
  assert.match(form, /review\.recommendation\.company/);
  assert.match(form, /Requested on/);
  assert.match(form, /Committee member/);
  assert.match(form, /review\.recipientName \|\| '—'/);
  assert.match(form, /review\.requestedAt/);
  assert.doesNotMatch(form, /Form sent|Response deadline/);
  assert.match(form, /Reason for recommendation/);
  assert.match(form, /Supplier response total/);
  assert.match(form, /name="committee-decision"/);
  assert.match(form, /value === 'Accepted' \? 'border-emerald-300 bg-emerald-50 text-emerald-800'/);
  assert.match(form, /'border-red-300 bg-red-50 text-red-700'/);
  assert.match(form, /submittedDecision\?\.decision === 'Rejected'[\s\S]*text-red-700/);
  assert.match(form, /Reason for this decision/);
  assert.match(form, /Your submitted decision/);
  assert.match(form, /Submitted by/);
  assert.match(form, /one decision per link/);
  assert.match(rfqs, /Submitted by/);
  assert.match(rfqs, /Resend link/);
  assert.match(app, /onResendCommitteeReview/);
  assert.match(app, /CommitteeReviewPage/);
  assert.doesNotMatch(app, /CommitteeDecisionPage/);
});

test('RFQ document contains the request and all supplier response details in one document', () => {
  const rfqs = source('../src/pages/RfqsPage.jsx');
  const modal = source('../src/components/ui/Modal.jsx');
  assert.match(rfqs, /RFQ details and supplier responses · \$\{detailRfq\.reference\}.*size="2xl"/);
  assert.match(rfqs, /label="Supplier email" value=\{<span className="break-all">/);
  assert.match(rfqs, /decision\.decision === 'Rejected'[\s\S]*text-red-700[\s\S]*decision\.decision === 'Accepted' \? 'text-emerald-700'/);
  assert.match(modal, /'2xl': 'max-w-7xl'/);
  assert.match(rfqs, /<DocumentTitle subtitle=\{loadedResponseDetails\.rfq\.title\}>REQUEST FOR QUOTATION<\/DocumentTitle>/);
  assert.match(rfqs, /Supplier response · \{quote\.supplier\}/);
  assert.doesNotMatch(rfqs, /<DocumentTitle subtitle=\{detailRfq\.title\}>RFQ QUOTATION<\/DocumentTitle>/);
  for (const field of [
    'RFQ reference', 'Requisition', 'Request title', 'Department', 'Response deadline',
    'Supplier contact', 'Supplier email', 'Supplier phone', 'Amount', 'Delivery days',
    'Delivery date', 'Company', 'Quality score', 'Rating score', 'Notes', 'Submitted', 'Status'
  ]) {
    assert.ok(rfqs.includes(`<DocumentField label="${field}"`), `RFQ document should include ${field}`);
  }
  assert.match(rfqs, /<DocumentSection title="Supplier itemized prices">/);
  assert.match(rfqs, /Items included in the invitation/);
  assert.match(rfqs, /Supplier comment/);
});

test('Committee RFQ workspace shows pending decisions and opens full quotation details', () => {
  const rfqs = source('../src/pages/RfqsPage.jsx');
  const committeeReviews = source('../../backend/src/routes/committee-review.js');
  assert.match(rfqs, /import \{ dedupeCommitteeReviews \} from '\.\.\/utils\/committeeReviews\.js'/);
  assert.match(rfqs, /const assignedReviews = dedupeCommitteeReviews\(reviews\)/);
  assert.match(rfqs, /const committeeOnly = assignedRoles\.includes\('committee'\)/);
  assert.match(rfqs, /committeeOnly && <div className="mb-6">[\s\S]*<CommitteeReviewsPanel/);
  assert.match(rfqs, /\{!committeeOnly && <>[\s\S]*<ReportToolbar/);
  assert.match(rfqs, /assignedReviews\.filter\(\(review\) => !review\.decisionSubmitted\)/);
  assert.match(rfqs, /onClick=\{\(\) => \{ setSelectedReviewId\(review\.id\); setError\(''\); \}\}/);
  assert.match(rfqs, /decisionSubmitted: true, responded: true/);
  assert.match(rfqs, /setSelectedReviewId\(null\)/);
  assert.match(rfqs, /title="Committee Quotations"/);
  assert.match(rfqs, /const \[reviewFilter, setReviewFilter\] = useState\('all'\)/);
  assert.match(rfqs, /<select value=\{reviewFilter\} onChange=\{\(event\) => setReviewFilter\(event\.target\.value\)\}/);
  assert.match(rfqs, /aria-label="Filter committee quotations"/);
  assert.match(rfqs, /<option value="accepted">Accepted by me \(\{acceptedReviews\.length\}\)<\/option>/);
  assert.match(rfqs, /<option value="all">All assigned RFQs \(\{assignedReviews\.length\}\)<\/option>/);
  assert.match(rfqs, /reviewFilter === 'accepted'[\s\S]*acceptedReviews\.filter\(matchesTitle\)/);
  assert.match(rfqs, /decisionForReview\(review\) === 'Accepted' \? 'Accepted by you'/);
  assert.match(rfqs, /decisionForReview\(review\) === 'Rejected'[\s\S]*border-red-200 bg-red-50 text-red-700/);
  assert.match(rfqs, /decision === 'Accept'[\s\S]*border-emerald-300 bg-emerald-50 text-emerald-800/);
  assert.match(rfqs, /decision === 'Deny'[\s\S]*border-red-300 bg-red-50 text-red-700/);
  assert.match(rfqs, /<option value="pending">Pending \(\{pendingReviews\.length\}\)<\/option>/);
  assert.match(rfqs, /<option value="submitted">Submitted \(\{submittedReviews\.length\}\)<\/option>/);
  assert.match(rfqs, /'Accepted by you'/);
  assert.match(rfqs, /'Denied by you'/);
  assert.match(rfqs, /aria-label="Search committee reviews by title"/);
  assert.match(rfqs, /filteredPendingReviews = pendingReviews\.filter\(matchesTitle\)/);
  assert.match(rfqs, /filteredSubmittedReviews = submittedReviews\.filter\(matchesTitle\)/);
  assert.match(rfqs, /onClick=\{\(\) => \{ setSelectedReviewId\(review\.id\); setError\(''\); \}\}[\s\S]*View/);
  assert.match(rfqs, /review\.overallDecision\?\.reason/);
  assert.match(committeeReviews, /decisionSubmitted: Boolean\(review\.submittedAt \|\| review\.status === 'Submitted'\)/);
  for (const detail of [
    'Requested items', 'Supplier quotations', 'Quoted item', 'Unit price', 'Line total',
    'Procurement recommendation', 'Submit decision'
  ]) assert.ok(rfqs.includes(detail), `Committee review details should include ${detail}`);
  assert.match(rfqs, /checked=\{decision === 'Accept'\}/);
  assert.match(rfqs, /checked=\{decision === 'Deny'\}/);
});

test('procurement overview groups every live metric into its business section', () => {
  const overview = source('../src/pages/OverviewPage.jsx');
  const app = source('../src/App.jsx');
  for (const label of [
    'Total Purchase Requests', 'Pending Requests', 'Approved Requests', 'Rejected Requests',
    'Total Requests Received', 'New Requests', 'Under Review', 'Processing', 'Completed', 'Rejected',
    'Total Purchase Orders', 'Pending Purchase Orders', 'Approved Purchase Orders',
    'Total RFQs', 'Draft RFQs', 'Sent RFQs', 'Evaluating RFQs', 'Awarded RFQs', 'Closed RFQs',
    'Total Suppliers', 'Total Stock Items', 'Low Stock Items'
  ]) assert.match(overview, new RegExp(label));
  assert.match(app, /api\('\/procurement\/received-requests\/stats'\)/);
  assert.match(app, /api\('\/rfqs\/stats'\)/);
  assert.match(overview, /grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4/);
  assert.match(overview, /min-h-\[112px\].*sm:min-h-\[120px\]/);
  assert.doesNotMatch(overview, /Recent requisitions/);
  assert.doesNotMatch(overview, /Inventory health/);
  assert.doesNotMatch(overview, /Keep every request moving/);
});

test('Procurement dashboard hides the requested status cards only for Procurement users', () => {
  const overview = source('../src/pages/OverviewPage.jsx');
  const cardsStart = overview.indexOf("if (procurementDashboard) {");
  const cardsEnd = overview.indexOf('return <div className="space-y-7">', cardsStart);
  const procurementCards = overview.slice(cardsStart, cardsEnd);
  for (const label of [
    'Rejected Requests', 'Under Review', 'Processing', 'Rejected', 'Draft RFQs', 'Awarded RFQs'
  ]) {
    assert.match(overview, new RegExp(`'${label}'`));
  }
  for (const label of [
    'Total Requests Received', 'Total RFQs Made', 'Total Purchase Orders', 'Total Suppliers', 'Total Users'
  ]) assert.match(procurementCards, new RegExp(`label: '${label}'`));
  assert.equal((procurementCards.match(/label: '/g) || []).length, 5);
  assert.match(procurementCards, /value: received\.total/);
  assert.match(procurementCards, /value: rfqs\.total/);
  assert.match(procurementCards, /value: purchaseOrders\.total/);
  assert.match(procurementCards, /value: suppliers\.total/);
  assert.match(procurementCards, /value: dashboard\?\.users\?\.total/);
  assert.doesNotMatch(procurementCards, /RFQs by status|RFQ status share/);
  assert.match(procurementCards, /<RfqMonthlyChart stats=\{rfqs\} \/>/);
  assert.match(overview, /RFQs made by month/);
  assert.match(overview, /grid-cols-12/);
  assert.match(overview, /grid min-w-\[48rem\] grid-cols-12/);
  assert.match(overview, /rolesForUser\(user\)\.includes\('procurement'\) && !rolesForUser\(user\)\.includes\('admin'\)/);
  assert.match(overview, /section\.metrics\.filter\(\(metric\) => !PROCUREMENT_HIDDEN_METRICS\.has\(metric\.label\)\)/);
});

test('Stock movements page hides its page header above the register controls', () => {
  const layout = source('../src/components/layout/AppLayout.jsx');

  assert.match(layout, /page !== 'Stock movements'/);
  assert.match(layout, /Review recorded receipts, issues, and inventory balance changes/);
});

test('Finance uploads can be reviewed before upload and after being saved', () => {
  const finance = source('../src/pages/SendToFinancePage.jsx');

  assert.match(finance, /function viewSelectedFile\(file, label\)/);
  assert.match(finance, /URL\.createObjectURL\(file\)/);
  assert.match(finance, /Review selected/);
  assert.match(finance, /Review uploaded/);
  assert.match(finance, /Remove selected/);
  assert.match(finance, /async function removeUploadedFile\(file\)/);
  assert.match(finance, /method: 'DELETE'/);
  assert.match(finance, /Remove uploaded document/);
  assert.match(finance, /onClick=\{\(\) => viewDocument\(file\.viewUrl/);
});

test('Goods receipts and Email Inbox hide their large page headers', () => {
  const layout = source('../src/components/layout/AppLayout.jsx');
  assert.match(layout, /page !== 'Goods receipts'/);
  assert.match(layout, /page !== 'Email Inbox'/);
});

test('Stock overview hides its page header and has no Record receipt button', () => {
  const layout = source('../src/components/layout/AppLayout.jsx');
  const inventory = source('../src/pages/InventoryPage.jsx');
  assert.match(layout, /page !== 'Stock overview'/);
  assert.doesNotMatch(inventory, /Record receipt|recordReceiptButtonClass|canReceive/);
});

test('Procurement sidebar hides Goods receipts without hiding it for other roles', () => {
  const sidebar = source('../src/components/layout/Sidebar.jsx');
  assert.doesNotMatch(sidebar, /user\.role === 'procurement' && name === 'Goods receipts'/);
  assert.match(sidebar, /canAccessPage\(user, name\)/);
});

test('Invoices is absent from the shared sidebar for all roles', () => {
  const sidebar = source('../src/components/layout/Sidebar.jsx');
  assert.doesNotMatch(sidebar, /\{ name: 'Invoices', icon: BriefcaseBusiness \}/);
  assert.doesNotMatch(sidebar, /name === 'Invoices'/);
});

test('Requester purchase form hides its page heading and requested optional sections', () => {
  const form = source('../src/components/portals/CreatePurchaseRequest.jsx');
  const app = source('../src/App.jsx');

  assert.match(app, /activePage === 'Create Purchase Request'/);
  assert.doesNotMatch(form, /PageHeader|Describe what your Department needs/);
  assert.doesNotMatch(form, /Budget code \*|<KeyValue label="Budget code">|budgetCode/);
  assert.doesNotMatch(form, /Priority\s*<select|<KeyValue label="Priority">|priority/);
  assert.match(form, /Requested date/);
  assert.doesNotMatch(form, /Required by/);
  assert.doesNotMatch(form, /PageCard title="Authorization"|Requested by|Approved by/);
  assert.doesNotMatch(form, /Supporting documents|AttachmentPicker|Attachments \(/);
});

test('Requester request register keeps controls without descriptive text above them', () => {
  const requests = source('../src/components/portals/RequesterRequests.jsx');
  const toolbar = source('../src/components/ui/ReportToolbar.jsx');

  assert.doesNotMatch(requests, /requests-date|requests-title|requests-context/);
  assert.doesNotMatch(requests, /Search register|Track every request/);
  assert.doesNotMatch(toolbar, /Filter the report, then print or download/);
});

test('Requester request status filter offers only the three requested statuses', () => {
  const requests = source('../src/components/portals/RequesterRequests.jsx');
  const options = requests.match(/const REQUESTER_STATUS_OPTIONS = \[([\s\S]*?)\n\];/);

  assert.ok(options);
  assert.deepEqual(
    [...options[1].matchAll(/\{ value: '([^']+)'/g)].map((match) => match[1]),
    ['Pending HOD Review', 'Payment in Progress', 'Payment Completed']
  );
  assert.match(requests, /<option value="">All statuses<\/option>/);
  assert.match(requests, /REQUESTER_STATUS_OPTIONS\.some\(\(option\) => option\.value === requestedStatus\)/);
});

test('Committee Messages identifies Committee and Procurement contacts', () => {
  const messages = source('../src/components/portals/PortalMessages.jsx');
  const page = source('../src/pages/PageContent.jsx');
  const access = source('../src/utils/access.js');

  assert.match(page, /userRole=\{data\.user\?\.role\}/);
  assert.match(messages, /const isCommittee = userRole === 'committee'/);
  assert.match(messages, /Active Committee accounts and Procurement staff will appear here/);
  const committee = {
    role: 'committee',
    roles: ['committee'],
    permissions: [
      { action: 'read', subject: 'Message', ownUserOnly: false },
      { action: 'review', subject: 'Quotation' }
    ]
  };
  assert.equal(canAccessPage(committee, 'Messages'), true);
  assert.equal(canAccessPage(committee, 'Users'), false);
});

test('My Department hides the heading above department cards', () => {
  const app = source('../src/App.jsx');
  const overview = source('../src/components/portals/SupervisorOverview.jsx');

  assert.match(app, /portal === 'supervisor' && \([\s\S]*?activePage === 'My Department'[\s\S]*?activePage === 'Procurement Requests'/);
  assert.doesNotMatch(overview, /eyebrow="Department"|title="My Department"|Details of your assigned Department/);
  assert.match(overview, /View all Department users/);
});

test('Supervisor sidebar uses role navigation without removed or create links', () => {
  const sidebar = source('../src/components/portals/SupervisorSidebar.jsx');
  const links = ROLE_NAVIGATION.supervisor[0].links.map(({ name }) => name);
  assert.ok(links.includes('My Procurement Requests'));
  assert.equal(links.includes('Create Purchase Request'), false);
  for (const removed of [
    'Department Overview',
    'My Department',
    'Department Users',
    'Procurement Requests',
    'Approvals',
    'Department Messages'
  ]) {
    assert.equal(links.includes(removed), false);
  }
  assert.match(sidebar, /roleNavigationGroupsForUser/);
  assert.match(sidebar, /includeWorkspacePages=\{false\}/);
});

test('Supervisor Stock Overview hides headings and reduces date filters to From and To', () => {
  const app = source('../src/App.jsx');
  const stock = source('../src/components/portals/SupervisorStock.jsx');
  const dateFilter = source('../src/components/ui/DateRangeFilter.jsx');

  assert.match(app, /activePage === 'Stock Overview'/);
  assert.match(stock, /dateFilterFromToOnly/);
  assert.match(stock, /dateFilterContent=\{<>[\s\S]*TABS\.map/);
  assert.match(stock, /Available Stock[\s\S]*Low Stock[\s\S]*Out of Stock/);
  assert.doesNotMatch(stock, /<PageCard title="Department stock overview"|Read-only view of inventory available/);
  assert.match(dateFilter, /xl:grid-cols-6/);
});

test('Supervisor request filters keep Status next to dates and remove the card heading and Requester filter', () => {
  const requests = source('../src/components/portals/SupervisorRequests.jsx');

  assert.match(requests, /dateFilterFromToOnly/);
  assert.match(requests, /dateFilterContent=\{<>[\s\S]*>Status<\/span>/);
  assert.doesNotMatch(requests, />Requester<\/span>|All requesters|getRequesters|filters\.requesterId/);
  assert.doesNotMatch(requests, /Department procurement requests|Every request raised by Requesters/);
  const filterBarStart = requests.indexOf('<FilterBar>');
  const filterBarEnd = requests.indexOf('</FilterBar>', filterBarStart);
  const cardFilters = requests.slice(filterBarStart, filterBarEnd);
  assert.match(cardFilters, /<SearchField/);
  assert.doesNotMatch(cardFilters, /Status|Requester/);
});

test('requisition details use the HHR reference and requested-at details everywhere', () => {
  const detail = source('../src/components/portals/RequestDetail.jsx');
  const documentView = source('../src/components/portals/ProcurementDocumentView.jsx');
  const officialForm = source('../src/components/documents/MaterialRequestDocument.jsx');
  const register = source('../src/components/portals/RequesterRequests.jsx');

  assert.match(detail, /requisitionDisplayReference\(requisition\)/);
  assert.match(detail, /<KeyValue label="Requested At">/);
  assert.doesNotMatch(detail, /label="Priority"/);
  assert.doesNotMatch(detail, /label="Budget code"/);
  assert.doesNotMatch(detail, /label="Decision at"/);
  assert.doesNotMatch(detail, /label="Required by"/);

  assert.match(documentView, /requisitionDisplayReference\(request\)/);
  assert.doesNotMatch(documentView, /label="Priority"/);
  assert.doesNotMatch(documentView, /label="Budget code"/);
  assert.doesNotMatch(documentView, /label="Decision date"/);
  assert.match(documentView, /label="Requested At"/);

  assert.match(officialForm, /requisitionDisplayReference\(requisition\)/);
  assert.match(officialForm, /Requested At:/);
  assert.doesNotMatch(officialForm, /paddedItems|official-blank-row/);
  assert.match(officialForm, /items\.length > 0 && <table className="official-table">/);
  assert.match(officialForm, /items\.some\(\(item, index\) => column\.hasValue\(item, index\)\)/);

  assert.match(register, /requisitionDisplayReference\(request\)/);
});

test('request view hides attachments and activity history in every portal', () => {
  const detail = source('../src/components/portals/RequestDetail.jsx');

  assert.doesNotMatch(detail, /DetailSection title=\{`Attachments/);
  assert.doesNotMatch(detail, /Approval & activity history/);
  assert.doesNotMatch(detail, /ActivityTimeline/);
  assert.doesNotMatch(detail, /AttachmentList/);
  assert.match(detail, /AttachmentPicker/);
});

test('request details hide forwarding history and official-form/print actions', () => {
  const detail = source('../src/components/portals/RequestDetail.jsx');

  assert.doesNotMatch(detail, /Forwarding history/);
  assert.doesNotMatch(detail, /Official form<\/button>/);
  assert.doesNotMatch(detail, /PrintButton|PrintHeader|showOfficial/);
  assert.match(detail, /label="Download PDF"/);
  assert.match(detail, /label="Download Excel"/);
});

test('Supervisor details provide stock visibility without approval or rejection controls', () => {
  const detail = source('../src/components/portals/RequestDetail.jsx');
  const official = source('../src/components/documents/MaterialRequestDocument.jsx');

  const itemsStart = detail.indexOf('<DetailSection title={`Items');
  const itemsEnd = detail.indexOf('</DetailSection>', itemsStart);
  const itemsSection = detail.slice(itemsStart, itemsEnd);
  // The items card lists the requested items only; no live stock table is shown.
  assert.doesNotMatch(itemsSection, /Live stock availability/);
  assert.doesNotMatch(itemsSection, /Approved by|SignatureUpload/);
  assert.match(detail, /Supervisor routing only/);
  assert.doesNotMatch(detail, /Approve request|Reject request|approvalSignature/);
  assert.match(official, /routingDestination/);
});

test('Supervisor routing allows only Stock Keeper or HOD, while Procurement requires HOD approval', () => {
  const approvals = source('../src/components/portals/SupervisorApprovals.jsx');
  const detail = source('../src/components/portals/RequestDetail.jsx');
  const received = source('../src/components/portals/ReceivedRequests.jsx');
  assert.match(approvals, /Supervisors cannot approve or reject requests/);
  assert.doesNotMatch(approvals, /value === 'Approve' \? 'Approve'/);
  assert.match(detail, /Supervisor routing/);
  assert.match(detail, /Send to Head of Department/);
  assert.match(detail, /Send to Stock Keeper/);
  assert.doesNotMatch(detail, /Live stock availability/);
  assert.doesNotMatch(detail, /Send to Procurement/);
  assert.match(detail, /Selected Destination/);
  assert.match(detail, /portalApi\.routeRequest\(requisition\.id, \{ destination, comments: routingComments\.trim\(\) \}\)/);
  assert.match(received, /Requests routed to Procurement after HOD approval appear here/);
});

test('Requester register shows current status separately from supervisor routing', () => {
  const requests = source('../src/components/portals/RequesterRequests.jsx');

  assert.match(requests, /'Current status'/);
  assert.doesNotMatch(requests, /Procurement status/);
  assert.doesNotMatch(requests, /procurementStatus/);
  assert.match(requests, /'Supervisor action'/);
  assert.match(requests, /\{statusLabel\(request\.status\)\}/);
  assert.match(requests, /label\.includes\('reject'\).*border-red-300 bg-red-50/s);
  assert.match(requests, /label\.includes\('accept'\).*border-emerald-300 bg-emerald-50 text-black/s);
  assert.match(requests, /statusLabel\(request\.status\)\.toLowerCase\(\)\.includes\('accept'\)[\s\S]*?rounded-full bg-success/);
  assert.match(requests, /label\.includes\('complet'\).*border-emerald-300 bg-emerald-50/s);
  assert.match(requests, /border-amber-300 bg-amber-50/);
  assert.match(requests, /requesterStatusClass\(request\.status\)/);
  assert.doesNotMatch(requests, /HOD destination:/);
  assert.match(requests, /\{supervisorActionLabel\(request\)\}/);
  assert.doesNotMatch(requests, />View items<\/ViewButton>/);
  assert.match(requests, /return `Sent to \$\{destination\}`/);
});

test('Supervisor request register hides Priority and Procurement status columns', () => {
  const requests = source('../src/components/portals/SupervisorRequests.jsx');

  assert.doesNotMatch(requests, /'Priority'/);
  assert.doesNotMatch(requests, /request\.priority/);
  assert.doesNotMatch(requests, /'Procurement status'/);
  assert.doesNotMatch(requests, /Under Procurement Review.*includes/);
});

test('Requester report places search and status beside date range without date type or preset', () => {
  const requests = source('../src/components/portals/RequesterRequests.jsx');
  const dateFilter = source('../src/components/ui/DateRangeFilter.jsx');

  assert.match(requests, /dateFilterFromToOnly/);
  assert.match(requests, /dateFilterContent=\{<>[\s\S]*>Status<\/span>[\s\S]*New Request/);
  const cardStart = requests.indexOf('<PageCard');
  const cardEnd = requests.indexOf('<ErrorState message={error}', cardStart);
  const cardContent = requests.slice(cardStart, cardEnd);
  assert.match(cardContent, /<SearchField/);
  assert.doesNotMatch(cardContent, /New Request/);
  assert.match(dateFilter, /children \? 'xl:grid-cols-6' : ''/);
});

test('received-request and RFQ registers keep their tools without top summary cards', () => {
  const received = source('../src/components/portals/ReceivedRequests.jsx');
  const rfqs = source('../src/pages/RfqsPage.jsx');
  const dateFilter = source('../src/components/ui/DateRangeFilter.jsx');
  assert.doesNotMatch(received, /SUMMARY_CARDS|aria-label="Received request summary"/);
  assert.doesNotMatch(received, /Requests Received from Departments/);
  assert.doesNotMatch(received, /Review and manage procurement requests formally forwarded/);
  assert.doesNotMatch(received, /Received requests register/);
  assert.doesNotMatch(received, /title="Requests register"/);
  assert.doesNotMatch(received, /Only complete requests explicitly forwarded/);
  assert.match(received, /grid grid-cols-1 gap-3 md:grid-cols-3/);
  assert.match(received, /className="field mt-0"/);
  assert.match(received, /w-full min-w-0 md:col-span-2/);
  assert.match(received, /<DateRangeFilter\s+fromToOnly/);
  assert.match(received, /label="Search request"/);
  assert.match(received, /placeholder="Search request"/);
  assert.doesNotMatch(received, /Search requester/);
  assert.doesNotMatch(received, /Search department/);
  assert.doesNotMatch(received, /All statuses/);
  assert.doesNotMatch(received, /Submission \/ forwarding/);
  assert.match(received, /DownloadButton exportKey=\{report\.exportKey\} format="pdf"/);
  assert.match(received, /DownloadButton exportKey=\{report\.exportKey\} format="xlsx"/);
  assert.doesNotMatch(received, /format="csv"|Download CSV/);
  assert.doesNotMatch(rfqs, /SUMMARY_CARDS|currentStats/);
  assert.match(rfqs, /Create RFQ/);
  assert.match(rfqs, /Filter by response/);
  assert.match(rfqs, /RFQ status/);
  assert.match(rfqs, /dateFilterFromToOnly/);
  assert.match(rfqs, /dateFilterContent=\{<>[\s\S]*RFQ status[\s\S]*Filter by response/);
  assert.doesNotMatch(rfqs, /<div className="mb-4 grid gap-3 sm:grid-cols-2 sm:justify-end">/);
  assert.match(dateFilter, /fromToOnly = false/);
});

test('add supplier form does not ask for a contact person', () => {
  const suppliers = source('../src/pages/SuppliersPage.jsx');
  const layout = source('../src/components/layout/AppLayout.jsx');
  const pageContent = source('../src/pages/PageContent.jsx');
  assert.match(suppliers, /Supplier name/);
  assert.match(suppliers, /Email/);
  assert.match(suppliers, /Phone/);
  assert.match(suppliers, /\['city', 'district', 'sector', 'cell'\]/);
  assert.match(suppliers, /address: legacyAddress/);
  assert.match(suppliers, /'Address'/);
  assert.doesNotMatch(suppliers, /Contact person/);
  assert.doesNotMatch(suppliers, /contactName: ''/);
  assert.match(layout, /page !== 'Suppliers' && page !== 'Purchase orders'/);
  assert.doesNotMatch(layout, /Search suppliers/);
  assert.match(pageContent, /dateFilterFromToOnly=\{page === 'Suppliers'\}/);
});

test('supplier directory hides rating and status columns and wires edit and safe removal', () => {
  const suppliers = source('../src/pages/SuppliersPage.jsx');
  const app = source('../src/App.jsx');
  assert.doesNotMatch(suppliers, /'Rating'|'Status'|StatusBadge/);
  assert.match(suppliers, /aria-label=\{`Edit \$\{supplier\.name\}`\}/);
  assert.match(suppliers, /aria-label=\{`Delete \$\{supplier\.name\}`\}/);
  assert.match(suppliers, /onUpdate\(editingSupplier\.id, form\)/);
  assert.match(suppliers, /onDelete\(deletingSupplier\.id\)/);
  assert.match(suppliers, /history will be kept/i);
  assert.match(app, /onUpdateSupplier: \(id, form\) => mutate\(`\/suppliers\/\$\{id\}`, form, 'PATCH'\)/);
  assert.match(app, /onDeleteSupplier: \(id\) => mutate\(`\/suppliers\/\$\{id\}`, \{\}, 'DELETE'\)/);
});

test('Procurement Committee page exposes the contact fields and CRUD actions', () => {
  const page = source('../src/pages/ProcurementCommitteePage.jsx');
  const sidebar = source('../src/components/layout/Sidebar.jsx');
  assert.match(page, /First name/);
  assert.match(page, /Last name/);
  assert.match(page, /Email/);
  assert.match(page, /Phone number/);
  assert.match(page, /onCreate/);
  assert.match(page, /onUpdate\(editingMember\.id, form\)/);
  assert.match(page, /onDelete\(deletingMember\.id\)/);
  assert.doesNotMatch(sidebar, /PROCUREMENT_COMMITTEE_PAGE, icon: Users/);
  const usersPage = source('../src/pages/AdminPages.jsx');
  assert.match(usersPage, /Import committee members/);
  assert.match(usersPage, /onImportCommitteeMembers/);
});

test('supplier page presents the public RFQ quotation form without internal prices', () => {
  const supplierPage = source('../src/components/portals/SupplierRfqPage.jsx');
  assert.match(supplierPage, /View RFQ & Submit Quotation/);
  assert.match(supplierPage, /Supplier quotation portal/);
  assert.match(supplierPage, /Message from Procurement/);
  assert.match(supplierPage, /Your unit price \(RWF\)/);
  assert.match(supplierPage, /Submit Quotation/);
  assert.match(supplierPage, /Quotation terms and conditions/);
  assert.match(supplierPage, /Delivery date and time/);
  assert.doesNotMatch(supplierPage, /Open RFQ quotation form/);
  assert.match(supplierPage, /View RFQ & Submit Quotation/);
  assert.match(supplierPage, /select-supplier/);
  assert.match(supplierPage, /Supplier name/);
  assert.doesNotMatch(supplierPage, /<select|Select your supplier/);
  assert.doesNotMatch(supplierPage, /Verify supplier email|request-code|verification code/i);
  assert.match(supplierPage, /supplierToken/);
  assert.match(supplierPage, /type="datetime-local" min=\{nowInputValue\(\)\}/);
  assert.match(supplierPage, /toUtcDateTimeInputValue\(form\.deliveryDate\)/);
  assert.match(supplierPage, /calendarDaysUntilDateTimeInput\(form\.deliveryDate\)/);
  assert.match(supplierPage, /Choose a delivery date and time to calculate the duration\./);
  assert.match(supplierPage, /Delivery duration: \{deliveryDurationLabel\(rfq\.quotation\.deliveryDays \?\? deliveryDuration\)\}/);
  assert.doesNotMatch(supplierPage, /Quotation validity|validityDays/);
  assert.match(supplierPage, /Supplier remarks/);
  assert.match(supplierPage, /quotation/);
  assert.doesNotMatch(supplierPage, /Request for quotation/);
  assert.doesNotMatch(supplierPage, /itemComments/);
  assert.doesNotMatch(supplierPage, /'Description'/);
  assert.doesNotMatch(supplierPage, /'Comment'/);
  assert.doesNotMatch(supplierPage, /Quotation total/);
  assert.match(supplierPage, /Your response total/);
  assert.match(supplierPage, /text-base font-bold/);
  assert.doesNotMatch(supplierPage, /rfq\.justification/);
  assert.doesNotMatch(supplierPage, /Priority/);
  assert.doesNotMatch(supplierPage, /Required by/);
  assert.doesNotMatch(supplierPage, /Estimated total/);
  assert.doesNotMatch(supplierPage, /Est\. unit/);
  assert.doesNotMatch(supplierPage, /estimatedUnitCost/);
  assert.doesNotMatch(supplierPage, /\bdepartment\b/i);
  assert.match(supplierPage, /rfq\.supplierDisplayReference/);
  assert.doesNotMatch(supplierPage, /rfq\.requisitionDisplayReference/);
  assert.match(supplierPage, /\['Item', 'Qty', 'Unit', 'Your unit price \(RWF\)', 'Your total'\]/);

  assert.match(supplierPage, /<header className="no-print border-b bg-white">/);
  assert.match(supplierPage, /hidePrintHeader/);
  const printToolbar = source('../src/components/ui/PublicPrintToolbar.jsx');
  assert.match(printToolbar, /hidePrintHeader = false/);
  assert.match(printToolbar, /\{!hidePrintHeader && <PrintHeader/);
});

test('public response forms show a single submitted response instead of an editable form', () => {
  const supplierPage = source('../src/components/portals/SupplierRfqPage.jsx');
  const requestPage = source('../src/components/portals/RequestResponsePage.jsx');

  assert.match(supplierPage, /const responded = Boolean\(rfq\?\.quotation\)/);
  assert.match(supplierPage, /responded \? <strong>\{currency\(price\)\}<\/strong>/);
  assert.match(supplierPage, /Response submitted\{rfq\.quotation\.submittedAt/);
  assert.match(supplierPage, /Only one response is accepted for each form/);

  assert.match(requestPage, /<span className="block text-black">Department<\/span>/);
  assert.match(requestPage, /\{request\.department \|\| '—'\}/);
  assert.match(requestPage, /const responded = submitted \|\| Boolean\(request\?\.responded\)/);
  assert.match(requestPage, /\{responded \? 'Your response' : 'Add your comment'\}/);
  assert.match(requestPage, /Response submitted/);
  assert.match(requestPage, /Only one response is accepted for each form/);
  assert.match(requestPage, /request\.response/);
  assert.match(requestPage, /\{request\.message && <section/);
  assert.match(requestPage, /Message from Procurement/);
  assert.match(requestPage, /\{request\.message\}/);
  assert.match(requestPage, /request\.senderName \|\| request\.senderSignature/);
  assert.match(requestPage, /Sent by/);
  assert.match(requestPage, /request\.senderSignature/);
});

test('the Procurement document view no longer offers response links', () => {
  const documentView = source('../src/components/portals/ProcurementDocumentView.jsx');
  assert.doesNotMatch(documentView, /Response links|openLinksModal|resendRequisitionForm|getRequisitionForms/);
});

test('forwarded request can send requested items to another user', () => {
  const documentView = source('../src/components/portals/ProcurementDocumentView.jsx');
  const app = source('../src/App.jsx');

  const api = source('../../backend/src/routes/api.js');
  const payments = source('../../backend/src/routes/payments.js');

  assert.doesNotMatch(documentView, /Send to Finance|sendToFinance|openSendModal|sendReceivedRequestToFinance|Comment to Finance/);
  assert.doesNotMatch(documentView, /Peticash|sendRequisitionEmail|SignatureUpload/);

  assert.doesNotMatch(documentView, /Response links/);
  assert.match(app, /sendReceivedRequestToFinance: \(id, payload\) => post\(`\/procurement\/received-requests\/\$\{id\}\/send-to-finance`, payload\)/);
  assert.match(api, /router\.post\('\/procurement\/received-requests\/:id\/send-to-finance', allowRoles\(\.\.\.procurementRoles\)/);
  assert.match(api, /'Procurement sent a request to Finance'/);
  assert.match(api, /This request has already been sent to Finance\./);
  // Finance sees everything forwarded to it, whether by the HOD or by Procurement.
  assert.match(payments, /r\.finance_forwarded_at IS NOT NULL/);
  assert.match(payments, /pr\.is_emergency = 1 AND pr\.finance_reviewer_id = \?/);
});

test('completed requests disable procurement processing and sending to Finance', () => {
  const documentView = source('../src/components/portals/ProcurementDocumentView.jsx');

  assert.match(documentView, /import \{ normalizeStatus \} from '\.\.\/\.\.\/utils\/status\.js'/);
  assert.match(documentView, /const requestCompleted = \['Completed', 'Payment Completed'\]\.includes\(normalizeStatus\(request\?\.status\)\)/);
  assert.match(documentView, /function continueProcessing\(\) \{\s*if \(requestCompleted\) return;/);
  assert.match(documentView, /disabled=\{requestCompleted\}[\s\S]*?<FileCheck2 size=\{14\} \/>Continue Procurement Processing/);
  assert.doesNotMatch(documentView, /Send to Finance|sendToFinance|openSendModal/);
});

test('procurement request details do not expose monetary values', () => {
  const documentView = source('../src/components/portals/ProcurementDocumentView.jsx');

  assert.doesNotMatch(documentView, /Unit cost|Grand total|estimatedUnitCost|sendTotal|currency\(/);
  assert.match(documentView, /Requested items/);
  assert.match(documentView, /Quantity/);

  const occurrences = (label) => documentView.split(label).length - 1;
  assert.equal(occurrences('Back to Received Requests'), 0, 'page navigation is provided by breadcrumbs');
  assert.equal(occurrences('Continue Procurement Processing'), 1, 'only the header button should remain');
});

test('procurement request item table labels its item number as No', () => {
  const documentView = source('../src/components/portals/ProcurementDocumentView.jsx');
  assert.match(documentView, /\['No', 'Item', 'Description', 'Quantity', 'Unit', 'Remarks'\]/);
});

test('inventory forms and exports do not expose unit costs', () => {
  const inventoryPage = source('../src/pages/InventoryPage.jsx');
  const exports = source('../../backend/src/services/exports.js');

  assert.doesNotMatch(inventoryPage, /unitCost|unit cost/i);
  assert.doesNotMatch(exports, /i\.unit_cost AS 'Unit cost'/);
});

test('payment details hide payment reference and required payment date', () => {
  const paymentWorkspace = source('../src/components/portals/PaymentWorkspace.jsx');

  assert.doesNotMatch(paymentWorkspace, /\{ label: 'Payment reference'|\{ label: 'Required payment date'/);
  // Petty Cash no longer types a reference or recipient: the backend generates
  // the reference and the recipient comes from the Finance instruction.
  assert.doesNotMatch(paymentWorkspace, /<label className="text-xs font-bold">(Payment reference|Recipient)\n/);
});

test('page containers fill the available width and stay left aligned everywhere', () => {
  const shells = [
    '../src/components/layout/AppLayout.jsx',
    '../src/components/portals/PortalLayout.jsx'
  ];
  for (const path of shells) {
    const shell = source(path);
    assert.match(shell, /className="w-full max-w-none px-5 pb-10 pt-7 sm:px-8"/);
    assert.doesNotMatch(shell, /mx-auto max-w-\[1440px\]/);
  }

  const publicPages = [
    '../src/components/portals/CommitteeReviewPage.jsx',
    '../src/components/portals/PurchaseOrderApprovalPage.jsx',
    '../src/components/portals/RequestResponsePage.jsx',
    '../src/components/portals/SupplierRfqPage.jsx',
    '../src/components/portals/SupplierPricingPage.jsx'
  ];
  for (const path of publicPages) {
    const page = source(path);
    assert.match(page, /w-full max-w-none/);
    assert.doesNotMatch(page, /mx-auto[^"]*max-w-(?:5|6)xl/);
  }
});

test('all signature uploads require removal before a replacement', () => {
  const upload = source('../src/components/ui/SignatureUpload.jsx');
  const receipts = source('../src/components/ui/SupplierGRNForm.jsx');
  const rfqs = source('../src/pages/RfqsPage.jsx');
  const publicApproval = source('../src/components/portals/PurchaseOrderApprovalPage.jsx');

  assert.match(upload, /!value && <button/);
  assert.match(upload, /onClick=\{\(\) => onChange\(null\)\}/);
  assert.doesNotMatch(upload, /Replace image|requireRemovalBeforeReplace/);
  assert.match(upload, /className="flex min-h-\[64px\] min-w-0 items-center"/);
  assert.match(upload, /className="max-h-16 max-w-full object-contain"/);
  assert.match(upload, /<button type="button" disabled=\{disabled \|\| busy\}/);
  assert.match(upload, /className="mt-2 inline-flex items-center gap-1\.5 rounded-lg border border-brand/);
  assert.doesNotMatch(upload, /ml-auto/);
  assert.match(receipts, /signatureWorkflowStatus/);
  for (const [name, source] of Object.entries({ rfqs, publicApproval })) {
    assert.match(source, /<SignatureUpload/, `${name} must use the shared removal-guarded signature uploader`);
  }
});

test('date range filter can show only From and To inputs', () => {
  const dateFilter = source('../src/components/ui/DateRangeFilter.jsx');

  assert.match(dateFilter, /fromToOnly = false/);
  const fromToOnlyStart = dateFilter.indexOf('if (fromToOnly)');
  const compactStart = dateFilter.indexOf('if (compact)');
  assert.ok(fromToOnlyStart > -1);
  assert.ok(compactStart > fromToOnlyStart);
  const simpleBlock = dateFilter.slice(fromToOnlyStart, compactStart);

  assert.match(simpleBlock, /label="From"/);
  assert.match(simpleBlock, /label="To"/);
  assert.doesNotMatch(simpleBlock, /Preset/);
  assert.doesNotMatch(simpleBlock, /Clear dates/);
});

test('Goods receipts page exposes only the role-gated supplier Create GRN action', () => {
  const page = source('../src/pages/GoodsReceiptsPage.jsx');
  const form = source('../src/components/ui/GoodsReceiptForm.jsx');
  const pageCard = source('../src/components/ui/PageCard.jsx');
  const inventory = source('../src/pages/InventoryPage.jsx');

  assert.match(page, /Create GRN/);
  assert.match(page, /\['admin', 'storekeeper', 'procurement'\]\.includes\(user\?\.role\)/);
  assert.match(page, /onClick=\{\(\) => openSupplierGRN\(order\)\}/);
  assert.doesNotMatch(page, /Receipt register/);
  assert.doesNotMatch(page, /<GoodsReceiptForm/);
  assert.match(form, /itemId: Number\(form\.itemId\), quantity: Number\(form\.quantity\)/);
  assert.match(form, /FormActions busy=\{busy\} disabled=\{!items\.length\}/);
  assert.match(pageCard, /disabled=\{busy \|\| disabled\}/);
  // Stock receipts stay on the purchase-order workflow; Stock overview no
  // longer exposes a second stock-moving form.
  assert.doesNotMatch(inventory, /GoodsReceiptForm|onReceive|Record receipt/);
});

test('Create RFQ includes the Procurement signature in the supplier email and form', () => {
  const rfqs = source('../src/pages/RfqsPage.jsx');
  const supplierForm = source('../src/components/portals/SupplierRfqPage.jsx');
  assert.match(rfqs, /<SignatureUpload label="Procurement signature"/);
  assert.match(rfqs, /Upload a Procurement signature to include with the supplier quotation form/);
  assert.match(rfqs, /senderSignature,/);
  assert.match(supplierForm, /Procurement contact/);
  assert.match(supplierForm, /rfq\.senderSignature/);
});

test('Email Inbox refreshes incoming mail and keeps Procurement notifications visible', () => {
  const inbox = source('../src/pages/EmailInboxPage.jsx');
  const server = source('../../backend/src/server.js');
  // The backend owns mailbox syncing. The page reads the stored messages so a
  // temporary Gmail failure cannot replace the visible inbox with an error.
  assert.match(server, /inboxSyncTimer = setInterval\(\(\) => \{ void runInboxSync\(\); \}, intervalMs\)/);
  const mountEffect = /useEffect\(\(\) => \{([\s\S]*?)\}, \[\]\);/.exec(inbox)?.[1] || '';
  assert.match(mountEffect, /void loadInbox\(\)/);
  assert.doesNotMatch(mountEffect, /syncInbox/);
  assert.match(inbox, /window\.setInterval\(\(\) => \{ void loadInbox\(\); \}, 30000\)/);
  assert.match(inbox, /window\.clearInterval\(interval\)/);
  assert.match(inbox, /status\.redirectUri/);
  assert.match(inbox, /Showing the most recently synced messages/);
  assert.doesNotMatch(inbox, /if \(!currentStatus\.connected\) \{[\s\S]*?setMessages\(\[\]\)/);
  assert.match(inbox, /Internal Procurement notifications are readable even when Gmail is/);
  assert.match(inbox, /Recent mail and Procurement notifications/);
  assert.match(inbox, /message\.kind === 'notification' \? 'Notification' : 'Email'/);
});
