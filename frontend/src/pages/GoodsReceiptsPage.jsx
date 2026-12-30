import ViewButton from '../components/ui/ViewButton.jsx';
import { useState } from 'react';
import { Building2, Check, PackageCheck, Plus, X } from 'lucide-react';
import PageCard, { EmptyState, ErrorMessage } from '../components/ui/PageCard.jsx';
import Modal from '../components/ui/Modal.jsx';
import SupplierGRNForm from '../components/ui/SupplierGRNForm.jsx';
import SignatureUpload from '../components/ui/SignatureUpload.jsx';
import DownloadButton from '../components/ui/DownloadButton.jsx';
import {
  DocumentField, DocumentFooter, DocumentHeader, DocumentInfo, DocumentSection,
  DocumentSheet, DocumentTitle
} from '../components/documents/DocumentTemplate.jsx';
import { dateLabel, dateTimeLabel } from '../utils/format.js';

const createButtonClass = 'inline-flex min-h-9 items-center justify-center gap-2 rounded-lg bg-brand px-4 py-2 text-xs font-bold text-black transition-colors hover:bg-accent-tint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50';
const decisionButtonClass = 'inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-brand bg-white px-3 py-2 text-xs font-bold text-black transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:cursor-not-allowed disabled:opacity-50';
const rowActionClass = 'inline-flex min-h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-brand bg-white px-2.5 py-1.5 text-[10px] font-semibold text-black transition hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50';
const rowPrimaryActionClass = 'inline-flex min-h-8 w-full items-center justify-center gap-1.5 rounded-lg bg-reference px-2.5 py-1.5 text-[10px] font-semibold text-black transition-colors hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50';

// One table row per sent purchase order, carrying its supplier's details.
function supplierRows(sentSuppliers) {
  return sentSuppliers.flatMap((supplier) => {
    const orders = supplier.purchaseOrders || [];
    if (!orders.length) return [{ supplier, order: null, key: `supplier-${supplier.supplierId || supplier.supplierName}` }];
    return orders.map((order) => ({ supplier, order, key: `order-${order.id}` }));
  });
}

function decisionLabel(order) {
  if (!order) return 'No purchase order';
  if (order.grnDecision === 'Allowed') return 'Allowed';
  if (order.grnDecision === 'Denied') return 'Rejected';
  return 'Decision needed';
}

function signatureStatusLabel(status) {
  if (status === 'Pending supervisor') return 'Pending for Reviewer signature';
  if (status === 'Pending procurement') return 'Pending for Procurement signature';
  if (status === 'Completed') return 'Completed';
  return status;
}

function receivableLines(order) {
  // Only rejected deliveries are excluded. Pending and accepted lines can be
  // documented on an allowed supplier's GRN; stock is still added only when a
  // Storekeeper accepts the line.
  return (order?.lines || []).filter((line) =>
    line.deliveryStatus !== 'Rejected' && Number(line.outstandingQuantity) > 0);
}

export default function GoodsReceiptsPage({
  user, onCreateSupplierGRN, onSupplierDecision, onSignProcurementGRN, onSendGrnToStockkeeper,
  sentSuppliers = [], pendingProcurementSignatures = []
}) {
  const [selectedSupplier, setSelectedSupplier] = useState(null);
  const [grnOrder, setGrnOrder] = useState(null);
  const [decidingOrder, setDecidingOrder] = useState(null);
  const [signatureByReceipt, setSignatureByReceipt] = useState({});
  const [signingReceiptId, setSigningReceiptId] = useState(null);
  const [signatureResult, setSignatureResult] = useState(null);
  const [sendResult, setSendResult] = useState('');
  const [sendingReceiptId, setSendingReceiptId] = useState(null);
  const [viewingCompletedReceipt, setViewingCompletedReceipt] = useState(false);
  const [error, setError] = useState('');
  const canCreate = ['admin', 'storekeeper', 'procurement'].includes(user?.role);
  const canSignProcurement = ['admin', 'procurement'].includes(user?.role);

  function openSupplierGRN(order) {
    setSelectedSupplier(null);
    setError('');
    setGrnOrder(order);
  }

  async function decide(order, decision) {
    setDecidingOrder(order.id);
    setError('');
    try {
      // A decision is terminal: the refreshed list removes denied orders and
      // marks allowed orders as ready for GRN creation.
      await onSupplierDecision(order.id, decision);
      setSelectedSupplier(null);
      setGrnOrder(null);
    } catch (exception) {
      setError(exception.message);
    } finally {
      setDecidingOrder(null);
    }
  }

  async function signProcurement(receipt) {
    const signature = signatureByReceipt[receipt.id];
    if (!signature) {
      setError('Upload the Received by signature before completing the Good Received Note.');
      return;
    }
    setSigningReceiptId(receipt.id);
    setError('');
    setSignatureResult(null);
    try {
      const result = await onSignProcurementGRN(receipt.id, signature);
      setSignatureByReceipt((current) => ({ ...current, [receipt.id]: null }));
      setSignatureResult({
        ...receipt,
        ...result,
        receivedSignature: signature,
        receivedByName: user?.name || 'Procurement',
        procurementSignature: signature,
        procurementSignedBy: user?.name || 'Procurement'
      });
    } catch (exception) {
      setError(exception.message || 'Could not complete the Good Received Note.');
    } finally {
      setSigningReceiptId(null);
    }
  }

  async function sendToStockkeeper(receipt) {
    setSendingReceiptId(receipt.id);
    setError('');
    setSendResult('');
    try {
      const result = await onSendGrnToStockkeeper(receipt.id);
      setSendResult(result.message || `${receipt.reference} sent to the assigned Stock Keepers.`);
      setSelectedSupplier(null);
    } catch (exception) {
      setError(exception.message || 'Could not send this Good Received Note to Stock Keepers.');
    } finally {
      setSendingReceiptId(null);
    }
  }

  return <>
    {sendResult && <p role="status" className="mb-4 rounded-lg border border-brand bg-hover px-4 py-3 text-center text-xs font-semibold text-black">
      {sendResult}
    </p>}
    <PageCard
      title="Sent suppliers"
      description={`${sentSuppliers.length} ${sentSuppliers.length === 1 ? 'supplier' : 'suppliers'} with purchase orders sent for delivery`}
      action={<span className="inline-flex items-center gap-1.5 rounded-full border border-brand bg-white px-3 py-1.5 text-[10px] font-bold text-black">
        <Building2 size={13} aria-hidden="true" />
        Awaiting goods receipt
      </span>}
    >
      {sentSuppliers.length ? <div className="overflow-x-auto">
        <table className="w-full min-w-[1180px] table-fixed border-collapse text-left text-xs">
          <colgroup>
            <col style={{ width: '14%' }} />
            <col style={{ width: '12%' }} />
            <col style={{ width: '10%' }} />
            <col style={{ width: '15%' }} />
            <col style={{ width: '15%' }} />
            <col style={{ width: '10%' }} />
            <col style={{ width: '9%' }} />
            <col style={{ width: '15%' }} />
          </colgroup>
          <thead className="bg-hover text-[10px] uppercase tracking-[.08em] text-black">
            <tr className="border-b border-subtle">
              {['Supplier', 'Contact person', 'Telephone', 'Email', 'Address', 'Purchase order', 'Decision', 'Actions']
                .map((cell) => <th key={cell} scope="col" className="whitespace-nowrap px-3 py-3.5 font-extrabold">{cell}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-subtle">
            {supplierRows(sentSuppliers).map(({ supplier, order, key }) => <tr key={key} className="align-top transition-colors hover:bg-hover">
              <td className="break-words px-3 py-4 font-extrabold leading-5 text-black">{supplier.supplierName}</td>
              <td className="break-words px-3 py-4 text-black">{supplier.supplierContact || 'â€”'}</td>
              <td className="break-words px-3 py-4 tabular-nums text-black">{supplier.supplierPhone || 'â€”'}</td>
              <td className="break-all px-3 py-4 text-black">{supplier.supplierEmail || 'â€”'}</td>
              <td className="break-words px-3 py-4 text-black">{supplier.supplierAddress || 'â€”'}</td>
              <td className="px-3 py-4">
                {order ? <>
                  <div className="break-words font-bold leading-5 text-black">{order.reference}</div>
                  <div className="mt-1 break-words text-[10px] leading-4 text-black">
                    {order.deliveryDate ? `Delivery ${dateLabel(order.deliveryDate)}` : 'No delivery date'}
                  </div>
                </> : 'â€”'}
              </td>
              <td className="px-3 py-4">
                <span className="inline-flex items-center gap-1 rounded-full border border-brand bg-white px-2.5 py-1 text-[10px] font-bold text-black">
                  {order?.grnDecision === 'Allowed' && <Check size={11} aria-hidden="true" />}
                  {decisionLabel(order)}
                </span>
                {order?.decisionReason && <div className="mt-1 break-words text-[10px] leading-4 text-black">{order.decisionReason}</div>}
              </td>
              <td className="px-3 py-4">
                <div className="flex flex-col gap-1.5">
                  <ViewButton onClick={() => setSelectedSupplier(supplier)}
                    aria-label={`View goods receiving for ${supplier.supplierName}`} className="w-full" />
                  {canCreate && order && order.grnDecision !== 'Allowed' && <>
                    <button type="button" disabled={decidingOrder === order.id}
                      onClick={() => decide(order, 'Allowed')} className={rowPrimaryActionClass}>
                      <Check size={12} aria-hidden="true" />Allow
                    </button>
                    <button type="button" disabled={decidingOrder === order.id}
                      onClick={() => decide(order, 'Denied')} className={rowActionClass}>
                      <X size={12} aria-hidden="true" />Reject
                    </button>
                  </>}
                  {canCreate && order && order.grnDecision === 'Allowed' && <button type="button"
                    disabled={!receivableLines(order).length}
                    title={receivableLines(order).length ? 'Create a Good Received Note' : 'Every line has been received or rejected'}
                    onClick={() => openSupplierGRN(order)} className={rowPrimaryActionClass}>
                    <Plus size={12} aria-hidden="true" />Create GRN
                  </button>}
                </div>
              </td>
            </tr>)}
          </tbody>
        </table>
      </div> : <EmptyState>
        <div className="flex min-h-[220px] flex-col items-center justify-center px-6 py-10">
          <span className="grid h-12 w-12 place-items-center rounded-2xl border border-brand bg-white text-black">
            <Building2 size={22} strokeWidth={1.7} aria-hidden="true" />
          </span>
          <h3 className="mt-4 text-sm font-bold text-black">No sent purchase orders yet</h3>
          <p className="mt-1 max-w-sm text-xs leading-5 text-black">
            Suppliers appear here as soon as their signed purchase order is sent.
          </p>
        </div>
      </EmptyState>}
    </PageCard>

    {canSignProcurement && <PageCard
      title="Good Received Notes awaiting Procurement signature"
      description="Upload the Received by signature after the Reviewer has signed. Completed notes are emailed to the supplier with a PDF copy."
    >
      {signatureResult && <div role="status" className="m-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-brand bg-hover px-4 py-3 text-xs">
        <div>
          <p className="font-bold">{signatureResult.message}</p>
          {signatureResult.emailDelivery?.ok
            ? <p className="mt-1">Signed PDF emailed to {signatureResult.emailRecipient || 'the supplier'}.</p>
            : signatureResult.emailDelivery
              ? <p className="mt-1">Email was not delivered: {signatureResult.emailDelivery.error?.message || signatureResult.emailDelivery.reason || 'unknown email error'}</p>
              : null}
        </div>
        <ViewButton onClick={() => setViewingCompletedReceipt(true)}
          aria-label={`View completed Good Received Note ${signatureResult.reference}`} />
      </div>}
      {pendingProcurementSignatures.length ? <div className="space-y-4 p-4">
        {pendingProcurementSignatures.map((receipt) => <div key={receipt.id} className="space-y-4">
          <article className="official-document business-document">
            <DocumentHeader meta={[receipt.reference, receipt.receivingDepartment, 'Goods receipt']} />
            <DocumentTitle>GOOD RECEIVED NOTE</DocumentTitle>
            <DocumentInfo>
              <DocumentField label="GRN reference" value={receipt.reference} />
              <DocumentField label="Status" value={signatureStatusLabel(receipt.signatureWorkflowStatus)} />
              <DocumentField label="Purchase order" value={receipt.purchaseOrder || '—'} />
              <DocumentField label="Supplier" value={receipt.supplier || receipt.suppliedBy || 'Supplier not recorded'} wide />
              <DocumentField label="Receiving Department" value={receipt.receivingDepartment || 'Department not recorded'} />
              <DocumentField label="GRN date" value={receipt.grnDate ? dateLabel(receipt.grnDate) : 'Date not recorded'} />
            </DocumentInfo>
            <div className="overflow-x-auto">
              <table className="official-table">
                <colgroup>
                  <col style={{ width: '34%' }} />
                  <col style={{ width: '14%' }} />
                  <col style={{ width: '16%' }} />
                  <col style={{ width: '36%' }} />
                </colgroup>
                <thead><tr>{['Item', 'Quantity', 'Unit', 'Receiving remarks'].map((heading) =>
                  <th key={heading}>{heading}</th>)}</tr></thead>
                <tbody>
                  {receipt.items.map((item, index) => <tr key={`${receipt.id}-${index}`}>
                    <td className="official-strong">{item.itemName}</td>
                    <td>{item.quantity}</td>
                    <td>{item.unit || 'unit'}</td>
                    <td>{item.comment || '—'}</td>
                  </tr>)}
                </tbody>
              </table>
            </div>
            <DocumentSection title="Verified by signature">
              {receipt.verifiedSignature
                ? <div>
                  <p className="official-label">{receipt.verifiedByName || 'Reviewer'}</p>
                  <img src={receipt.verifiedSignature} alt="Reviewer signature" className="max-h-16 max-w-full object-contain" />
                </div>
                : <p className="official-value">Reviewer signature is not recorded.</p>}
            </DocumentSection>
            <DocumentSection title="Received by signature">
              <SignatureUpload label="Upload signature image" value={signatureByReceipt[receipt.id] || null}
                onChange={(value) => setSignatureByReceipt((current) => ({ ...current, [receipt.id]: value }))}
                disabled={signingReceiptId === receipt.id} />
            </DocumentSection>
          </article>
          <div className="mx-auto flex max-w-[210mm] justify-end border-t border-subtle pt-4">
            <button type="button" onClick={() => void signProcurement(receipt)}
              disabled={!signatureByReceipt[receipt.id] || signingReceiptId === receipt.id} className={createButtonClass}>
              <Check size={14} aria-hidden="true" />
              {signingReceiptId === receipt.id ? 'Completing…' : 'Sign as Received by and complete'}
            </button>
          </div>
        </div>)}
      </div> : <EmptyState>
        <div className="px-6 py-8 text-center">
          <h3 className="text-sm font-bold text-black">No Good Received Notes awaiting your signature</h3>
          <p className="mt-1 text-xs text-black">Notes appear here after the Reviewer signs them.</p>
        </div>
      </EmptyState>}
    </PageCard>}

    {viewingCompletedReceipt && signatureResult && <Modal
      title={`Good Received Note · ${signatureResult.reference}`}
      size="xl"
      onClose={() => setViewingCompletedReceipt(false)}
    >
      <DocumentSheet label={`Completed Good Received Note ${signatureResult.reference}`}>
        <DocumentHeader meta={[signatureResult.reference, signatureResult.receivingDepartment, 'Goods receipt']} />
        <DocumentTitle>GOOD RECEIVED NOTE</DocumentTitle>
        <DocumentInfo>
          <DocumentField label="GRN reference" value={signatureResult.reference} />
          <DocumentField label="Status" value="Completed" />
          <DocumentField label="Purchase order" value={signatureResult.purchaseOrder || '—'} />
          <DocumentField label="Supplier" value={signatureResult.supplier || signatureResult.suppliedBy || 'Supplier not recorded'} wide />
          <DocumentField label="Receiving Department" value={signatureResult.receivingDepartment || 'Department not recorded'} />
          <DocumentField label="GRN date" value={signatureResult.grnDate ? dateLabel(signatureResult.grnDate) : 'Date not recorded'} />
        </DocumentInfo>
        <div className="overflow-x-auto">
          <table className="official-table">
            <colgroup>
              <col style={{ width: '34%' }} />
              <col style={{ width: '14%' }} />
              <col style={{ width: '16%' }} />
              <col style={{ width: '36%' }} />
            </colgroup>
            <thead><tr>{['Item', 'Quantity', 'Unit', 'Receiving remarks'].map((heading) =>
              <th key={heading}>{heading}</th>)}</tr></thead>
            <tbody>
              {signatureResult.items.map((item, index) => <tr key={`${signatureResult.id}-${index}`}>
                <td className="official-strong">{item.itemName}</td>
                <td>{item.quantity}</td>
                <td>{item.unit || 'unit'}</td>
                <td>{item.comment || '—'}</td>
              </tr>)}
            </tbody>
          </table>
        </div>
        <DocumentSection title="Signatures">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <p className="official-label">Verified by · {signatureResult.verifiedByName || 'Reviewer'}</p>
              {signatureResult.verifiedSignature && <img src={signatureResult.verifiedSignature}
                alt="Reviewer signature" className="mt-2 max-h-20 max-w-full object-contain" />}
              <p className="official-subtext">
                Signed {signatureResult.supervisorSignedAt ? dateTimeLabel(signatureResult.supervisorSignedAt) : 'date not recorded'}
              </p>
            </div>
            <div>
              <p className="official-label">Received by · {signatureResult.receivedByName}</p>
              {signatureResult.receivedSignature && <img src={signatureResult.receivedSignature}
                alt="Procurement signature" className="mt-2 max-h-20 max-w-full object-contain" />}
              <p className="official-subtext">
                Signed {signatureResult.procurementSignedAt ? dateTimeLabel(signatureResult.procurementSignedAt) : 'date not recorded'}
              </p>
            </div>
          </div>
        </DocumentSection>
        <DocumentSection title="Supplier delivery">
          <p className="official-value">
            {signatureResult.emailDelivery?.ok
              ? `Signed PDF emailed to ${signatureResult.emailRecipient || 'the supplier'}.`
              : `Email was not delivered: ${signatureResult.emailDelivery?.error?.message || signatureResult.emailDelivery?.reason || 'unknown email error'}`}
          </p>
        </DocumentSection>
        <DocumentFooter reference={signatureResult.reference}
          note={signatureResult.emailDelivery?.ok ? 'Completed and sent to supplier' : 'Completed; supplier email was not delivered'} />
      </DocumentSheet>
      <div className="flex justify-end gap-2 border-t border-subtle pt-4">
        <DownloadButton type="goodsReceipt" id={signatureResult.id} />
        <button type="button" onClick={() => setViewingCompletedReceipt(false)}
          className="rounded-lg border border-brand px-4 py-2 text-xs font-bold transition-colors hover:bg-accent-tint">
          Close
        </button>
      </div>
    </Modal>}

    <ErrorMessage>{error}</ErrorMessage>

    {selectedSupplier && <Modal
      title="Goods receiving"
      size="lg"
      onClose={() => setSelectedSupplier(null)}
    >
      <ErrorMessage>{error}</ErrorMessage>

      <DocumentSheet label={`Goods receiving for ${selectedSupplier.supplierName}`}>
        <DocumentHeader meta={[selectedSupplier.supplierName, 'Goods receiving']} />
        <DocumentTitle>GOODS RECEIVING</DocumentTitle>

        <DocumentInfo>
          <DocumentField label="Supplier" value={selectedSupplier.supplierName} />
          <DocumentField label="Contact person" value={selectedSupplier.supplierContact || 'â€”'} />
          <DocumentField label="Telephone" value={selectedSupplier.supplierPhone || 'â€”'} />
          <DocumentField label="Email" value={selectedSupplier.supplierEmail || 'â€”'} />
          <DocumentField label="Address" value={selectedSupplier.supplierAddress || 'â€”'} wide />
        </DocumentInfo>

        {(selectedSupplier.purchaseOrders || []).map((order) => <DocumentSection key={order.id}
          title={`Purchase order ${order.reference}`}>
          <DocumentInfo>
            <DocumentField label="Receiving department" value={order.departmentName || 'Not recorded'} />
            <DocumentField label="Expected delivery" value={order.deliveryDate ? dateLabel(order.deliveryDate) : 'â€”'} />
            <DocumentField label="Decision" value={order.grnDecision || 'Decision needed'} />
          </DocumentInfo>

          {canCreate && <div className="no-print mb-3 flex flex-wrap items-center justify-end gap-2">
            {order.grnDecision !== 'Allowed' ? <>
              <button
                type="button"
                disabled={decidingOrder === order.id}
                onClick={() => decide(order, 'Allowed')}
                className={decisionButtonClass}
              >
                <Check size={14} aria-hidden="true" />Allow
              </button>
              <button
                type="button"
                disabled={decidingOrder === order.id}
                onClick={() => decide(order, 'Denied')}
                className={decisionButtonClass}
              >
                <X size={14} aria-hidden="true" />Reject
              </button>
            </> : <span className="inline-flex items-center gap-1.5 border border-brand bg-white px-3 py-1.5 text-[10px] font-bold text-black">
              <Check size={13} aria-hidden="true" />Allowed
            </span>}
            <button
              type="button"
              disabled={order.grnDecision !== 'Allowed' || !receivableLines(order).length}
              title={order.grnDecision === 'Allowed' ? 'Create a Good Received Note' : 'Allow this supplier before creating a GRN'}
              onClick={() => openSupplierGRN(order)}
              className={createButtonClass}
            >
              <Plus size={15} aria-hidden="true" />Create GRN
            </button>
          </div>}

          <div className="overflow-x-auto">
            <table className="official-table">
              <thead>
                <tr>{['Item', 'Quantity', 'Unit'].map((heading) =>
                  <th key={heading}>{heading}</th>)}</tr>
              </thead>
              <tbody>
                {order.lines.map((line) => <tr key={line.purchaseOrderItemId}>
                  <td className="font-bold">{line.itemName}</td>
                  <td>{line.quantity}</td>
                  <td>{line.unit}</td>
                </tr>)}
              </tbody>
            </table>
          </div>

          {(order.goodsReceipts || []).map((receipt) => <DocumentSection key={receipt.id}
            title={`Good Received Note ${receipt.reference}`}>
            <DocumentInfo>
              <DocumentField label="Status" value={signatureStatusLabel(receipt.signatureWorkflowStatus)} />
              <DocumentField label="GRN date" value={receipt.grnDate ? dateLabel(receipt.grnDate) : 'Date not recorded'} />
              <DocumentField label="Stock Keeper" value={receipt.stockkeeperSubmittedAt ? 'Sent for physical receipt' : 'Not yet sent'} />
            </DocumentInfo>
            <div className="overflow-x-auto">
              <table className="official-table">
                <thead><tr>{['Item', 'Supplier-reported', 'Accepted into stock', 'Unit', 'Receiving remarks'].map((heading) =>
                  <th key={heading}>{heading}</th>)}</tr></thead>
                <tbody>
                  {receipt.items.map((item, index) => <tr key={`${receipt.id}-${index}`}>
                    <td className="official-strong">{item.itemName}</td>
                    <td>{item.quantity}</td>
                    <td>{item.acceptedQuantity}</td>
                    <td>{item.unit || 'unit'}</td>
                    <td>{item.comment || '—'}</td>
                  </tr>)}
                </tbody>
              </table>
            </div>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <div>
                <p className="official-label">Verified by · {receipt.verifiedByName || 'Reviewer'}</p>
                {receipt.verifiedSignature
                  ? <img src={receipt.verifiedSignature} alt="Reviewer signature" className="mt-2 max-h-20 max-w-full object-contain" />
                  : <p className="official-value">Pending Reviewer signature</p>}
                <p className="official-subtext">
                  Signed {receipt.reviewerSignedAt ? dateTimeLabel(receipt.reviewerSignedAt) : 'date not recorded'}
                </p>
              </div>
              <div>
                <p className="official-label">Received by · {receipt.receivedByName || 'Procurement'}</p>
                {receipt.receivedSignature
                  ? <img src={receipt.receivedSignature} alt="Procurement signature" className="mt-2 max-h-20 max-w-full object-contain" />
                  : <p className="official-value">Pending Procurement signature</p>}
                <p className="official-subtext">
                  Signed {receipt.procurementSignedAt ? dateTimeLabel(receipt.procurementSignedAt) : 'date not recorded'}
                </p>
              </div>
            </div>
            {receipt.signatureWorkflowStatus === 'Completed' && <div className="no-print mt-4 flex flex-wrap items-center justify-end gap-2">
              {canSignProcurement && (receipt.stockkeeperSubmittedAt
                ? <span className="inline-flex items-center gap-1.5 rounded-lg border border-brand bg-white px-3 py-2 text-[10px] font-bold text-black">
                  <PackageCheck size={13} aria-hidden="true" />Sent to Stock Keepers
                </span>
                : <button
                  type="button"
                  disabled={sendingReceiptId === receipt.id}
                  onClick={() => sendToStockkeeper(receipt)}
                  className={decisionButtonClass}
                >
                  <PackageCheck size={13} aria-hidden="true" />
                  {sendingReceiptId === receipt.id ? 'Sending…' : 'Send to Stock Keeper'}
                </button>)}
              <DownloadButton type="goodsReceipt" id={receipt.id} />
            </div>}
          </DocumentSection>)}
        </DocumentSection>)}

        <DocumentFooter reference={selectedSupplier.supplierName} note="Sent suppliers and goods receipt readiness" />
      </DocumentSheet>
    </Modal>}

    {grnOrder && <SupplierGRNForm
      supplier={sentSuppliers.find((entry) =>
        (entry.purchaseOrders || []).some((order) => order.id === grnOrder.id))}
      order={grnOrder}
      onClose={() => setGrnOrder(null)}
      onSubmit={onCreateSupplierGRN}
    />}

  </>;
}
