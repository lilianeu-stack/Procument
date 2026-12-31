import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, FileText, RefreshCw, X, XCircle } from 'lucide-react';
import StatusBadge from '../ui/StatusBadge.jsx';
import SignatureUpload from '../ui/SignatureUpload.jsx';
import Breadcrumbs from '../ui/Breadcrumbs.jsx';
import PurchaseOrderDocument from '../documents/PurchaseOrderDocument.jsx';
import ViewButton from '../ui/ViewButton.jsx';
import { currency, dateLabel, dateTimeLabel } from '../../utils/format.js';
import { useSavedSignature } from '../../utils/savedSignature.js';
import { EmptyState, ErrorState, KeyValue, LoadingState, TableScroll, primaryButtonClass, secondaryButtonClass } from './PortalUi.jsx';


// Purchase orders sent to the signed-in Head of Department for approval. A
// decision is recorded here, in the portal, with a reason and the approver's
// signature; an approved order is then sent to the supplier automatically.
// `initial` is the list the portal loader already fetched; while it is still
// undefined (first render after navigating here) the page fetches its own.
export default function PurchaseOrderApprovalsPage({ portalApi, initial, query = {} }) {
  const [approvals, setApprovals] = useState(Array.isArray(initial) ? initial : []);
  const [loading, setLoading] = useState(!Array.isArray(initial));
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [reason, setReason] = useState('');
  const [signature, setSignature] = useSavedSignature();
  const [pending, setPending] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [documentsOpen, setDocumentsOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const response = await portalApi.getMyPoApprovals();
      setApprovals(response.approvals || []);
    } catch (exception) {
      setError(exception.message || 'The approvals could not be loaded.');
    } finally { setLoading(false); }
  }, [portalApi]);

  // A fresh list from the portal loader replaces the one shown; without one
  // the page fetches its own queue.
  useEffect(() => {
    if (Array.isArray(initial)) setApprovals(initial);
    else load();
  }, [initial, load]);

  const openApproval = useCallback(async (id) => {
    setDetailLoading(true); setError(''); setNotice(''); setReason(''); setPending(''); setDocumentsOpen(false);
    try {
      const response = await portalApi.getMyPoApproval(id);
      setDetail(response.approval);
    } catch (exception) {
      setError(exception.message || 'The approval could not be opened.');
    } finally { setDetailLoading(false); }
  }, [portalApi]);

  useEffect(() => { if (query.approval) openApproval(query.approval); }, [query.approval, openApproval]);

  async function decide(decision) {
    if (!detail) return;
    if (!reason.trim()) { setError(decision === 'Rejected' ? 'A rejection reason is required.' : 'An approval reason is required.'); return; }
    if (decision === 'Approved' && !signature) { setError('Upload your signature image before approving.'); return; }
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await portalApi.decideMyPoApproval(detail.id, {
        decision, comment: reason.trim(), ...(decision === 'Approved' ? { signature } : {})
      });
      setNotice(result.message || `Purchase order ${decision.toLowerCase()}.`);
      setDetail(result.approval || detail);
      setPending('');
      await load();
    } catch (exception) {
      setError(exception.message || 'The decision could not be recorded.');
    } finally { setBusy(false); }
  }

  const filtered = approvals.filter((item) =>
    `${item.poReference} ${item.supplier || ''} ${item.senderName || ''} ${item.requisitionDisplayReference || ''} ${item.status}`
      .toLowerCase().includes(search.trim().toLowerCase())
  );

  if (detailLoading) return <LoadingState label="Opening purchase order…" />;

  if (detail) {
    const order = detail.purchaseOrder || {};
    const open = detail.status === 'Pending';
    return <div className="space-y-5">
      <Breadcrumbs items={[
        { label: 'Purchase order approvals', onClick: () => { setDetail(null); setNotice(''); setError(''); } },
        { label: order.reference || detail.purchaseOrder?.reference || 'Purchase order' }
      ]} />
      <section className="rounded-xl border border-brand bg-white">
        <header className="border-b border-subtle px-5 py-4">
          <h2 className="text-sm font-extrabold text-black">Purchase order {order.reference || detail.purchaseOrder?.reference || ''}</h2>
          <p className="mt-1 text-xs text-black">Sent by {detail.sender?.name || 'Procurement'} on {dateTimeLabel(detail.sentAt)}</p>
        </header>
        <div className="space-y-6 p-5">
          {error && <ErrorState message={error} />}
          {notice && <p role="status" className="rounded-lg border border-brand bg-white px-3 py-2 text-xs font-semibold text-black">{notice}</p>}
          <section>
            <h3 className="mb-3 text-xs font-extrabold uppercase tracking-wide">Approval request</h3>
            <dl className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
              <KeyValue label="Request status"><StatusBadge value={detail.status} /></KeyValue>
              <KeyValue label="Sent by">{detail.sender?.name}</KeyValue>
              <KeyValue label="Sent on">{dateTimeLabel(detail.sentAt)}</KeyValue>
              <KeyValue label="Link expires">{dateTimeLabel(detail.expiresAt)}</KeyValue>
              {detail.message && <KeyValue label="Message from Procurement" className="sm:col-span-2 lg:col-span-4">{detail.message}</KeyValue>}
              {detail.decidedAt && <KeyValue label="Decided on">{dateTimeLabel(detail.decidedAt)}</KeyValue>}
              {detail.decisionComment && <KeyValue label="Reason" className="sm:col-span-2 lg:col-span-4">{detail.decisionComment}</KeyValue>}
            </dl>
          </section>
          <section>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-extrabold uppercase tracking-wide">Official purchase order</h3>
              {detail.sourceDocuments && <button type="button" onClick={() => setDocumentsOpen(true)}
                className={secondaryButtonClass()}>
                <FileText size={14} />View RFQ, supplier responses & request
              </button>}
            </div>
            <div className="overflow-x-auto rounded-lg border border-brand bg-white p-3 sm:p-5">
              <PurchaseOrderDocument order={order} />
            </div>
          </section>
          {open && <section className="space-y-3">
            <h3 className="text-xs font-extrabold uppercase tracking-wide">Your decision</h3>
            {!pending ? <>
              <p className="text-xs text-black">Choose Approve or Reject. You will then be asked for a reason{signature ? '' : ' and, for an approval, your signature'} before the decision is recorded.</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={busy} onClick={() => { setPending('Approved'); setError(''); }} className={primaryButtonClass()}><CheckCircle2 size={14} />Approve</button>
                <button type="button" disabled={busy} onClick={() => { setPending('Rejected'); setError(''); }} className={secondaryButtonClass()}><XCircle size={14} />Reject</button>
              </div>
            </> : <div className="space-y-3 rounded-lg border border-brand bg-white p-4 text-xs">
              <strong>{pending === 'Approved' ? 'Confirm approval' : 'Confirm rejection'}</strong>
              <p className="text-black">{pending === 'Approved'
                ? 'The purchase order will be marked approved, Procurement will be notified, and the signed order will be sent to the supplier automatically.'
                : 'The purchase order will be rejected and Procurement will be told your reason.'}</p>
              <label className="block text-xs font-bold">{pending === 'Approved' ? 'Reason for approval' : 'Reason for rejection'} (required)
                <textarea rows="3" value={reason} onChange={(event) => { setReason(event.target.value); setError(''); }}
                  placeholder={pending === 'Approved' ? 'Explain why you approve this purchase order…' : 'Explain why you reject this purchase order…'}
                  className="field mt-1 h-auto py-2" />
              </label>
              {pending === 'Approved' && <>
                <SignatureUpload label="Approved by" value={signature} onChange={setSignature} disabled={busy} />
                <p className="text-[10px] text-black">Your signature is kept on the approval record. It is saved on your account and reused next time.</p>
              </>}
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={busy} onClick={() => decide(pending)} className={primaryButtonClass()}>
                  {busy ? 'Recording…' : `Confirm ${pending === 'Approved' ? 'approval' : 'rejection'}`}
                </button>
                <button type="button" disabled={busy} onClick={() => { setPending(''); setError(''); }} className={secondaryButtonClass()}>Back</button>
              </div>
            </div>}
          </section>}
        </div>
      </section>
      {documentsOpen && detail.sourceDocuments && <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/40 p-3 sm:p-6" role="dialog" aria-modal="true"
        aria-label="RFQ and request documents">
        <div className="flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-brand bg-white">
          <div className="flex items-center justify-between border-b border-brand px-5 py-4">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wider text-black">Supporting documents</p>
              <h2 className="text-lg font-extrabold">RFQ, supplier responses & request form</h2>
            </div>
            <button type="button" onClick={() => setDocumentsOpen(false)} aria-label="Close documents"
              className="rounded-lg p-2 hover:bg-brand/10"><X size={18} /></button>
          </div>
          <div className="overflow-y-auto p-4 sm:p-6">
            <section className="rounded-xl border border-brand p-4">
              <h3 className="text-sm font-extrabold">Request form · {detail.sourceDocuments.rfq.requisitionReference}</h3>
              <dl className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <KeyValue label="Request title">{detail.sourceDocuments.rfq.title}</KeyValue>
                <KeyValue label="Requester">{detail.sourceDocuments.rfq.requester}</KeyValue>
                <KeyValue label="Department">{detail.sourceDocuments.rfq.department}</KeyValue>
                <KeyValue label="Location">{detail.sourceDocuments.rfq.location}</KeyValue>
                <KeyValue label="Destination">{detail.sourceDocuments.rfq.requestedDestination}</KeyValue>
                <KeyValue label="Request type">{detail.sourceDocuments.rfq.requestType}</KeyValue>
                <KeyValue label="Priority">{detail.sourceDocuments.rfq.priority}</KeyValue>
                <KeyValue label="Required by">{dateTimeLabel(detail.sourceDocuments.rfq.requiredBy)}</KeyValue>
                <KeyValue label="Submitted">{dateTimeLabel(detail.sourceDocuments.rfq.requisitionSubmittedAt)}</KeyValue>
              </dl>
              {detail.sourceDocuments.rfq.justification && <p className="mt-3 whitespace-pre-wrap text-xs leading-5 text-black"><strong>Justification:</strong> {detail.sourceDocuments.rfq.justification}</p>}
              <h4 className="mt-4 text-xs font-extrabold">Items</h4>
              <TableScroll className="mt-2">
                <table className="official-table">
                  <thead><tr>{['Item', 'Description', 'Quantity'].map((label) => <th key={label}>{label}</th>)}</tr></thead>
                  <tbody>{detail.sourceDocuments.requisitionItems.map((item, index) => <tr key={`${item.itemName}-${index}`}>
                    <td className="font-semibold">{item.itemName}</td><td>{item.description || '—'}</td><td>{item.quantity} {item.unit}</td>
                  </tr>)}</tbody>
                </table>
              </TableScroll>
            </section>
            <section className="mt-4 rounded-xl border border-brand p-4">
              <h3 className="text-sm font-extrabold">RFQ · {detail.sourceDocuments.rfq.reference}</h3>
              <dl className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <KeyValue label="Status">{detail.sourceDocuments.rfq.status}</KeyValue>
                <KeyValue label="Issued">{dateTimeLabel(detail.sourceDocuments.rfq.issuedAt)}</KeyValue>
                <KeyValue label="Response deadline">{dateTimeLabel(detail.sourceDocuments.rfq.dueDate)}</KeyValue>
                <KeyValue label="Requisition">{detail.sourceDocuments.rfq.requisitionReference}</KeyValue>
              </dl>
              {detail.sourceDocuments.rfq.message && <p className="mt-3 whitespace-pre-wrap text-xs leading-5 text-black"><strong>Procurement message:</strong> {detail.sourceDocuments.rfq.message}</p>}
              {detail.sourceDocuments.rfq.instructions && <p className="mt-2 whitespace-pre-wrap text-xs leading-5 text-black"><strong>Instructions:</strong> {detail.sourceDocuments.rfq.instructions}</p>}
            </section>
            <section className="mt-4 rounded-xl border border-brand p-4">
              <h3 className="text-sm font-extrabold">Supplier responses ({detail.sourceDocuments.quotations.length})</h3>
              <div className="mt-3 space-y-3">{detail.sourceDocuments.quotations.map((quote) => <div key={quote.id} className="rounded-lg border border-brand p-3">
                <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="text-xs font-extrabold">{quote.supplier}</h4>
                  <span className="text-[10px] text-black">{quote.selected ? 'Selected supplier' : 'Submitted'} · {dateTimeLabel(quote.submittedAt)}</span></div>
                <dl className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <KeyValue label="Amount">{currency(quote.amount)}</KeyValue>
                  <KeyValue label="Delivery days">{quote.deliveryDays}</KeyValue>
                  <KeyValue label="Delivery date">{dateTimeLabel(quote.deliveryDate)}</KeyValue>
                  <KeyValue label="Company">{quote.company}</KeyValue>
                  <KeyValue label="Supplier contact">{quote.supplierContact}</KeyValue>
                  <KeyValue label="Supplier email">{quote.supplierEmail}</KeyValue>
                  <KeyValue label="Supplier phone">{quote.supplierPhone}</KeyValue>
                  <KeyValue label="Notes">{quote.notes}</KeyValue>
                </dl>
                {quote.items.length > 0 && <TableScroll className="mt-3"><table className="official-table">
                  <thead><tr>{['Item', 'Quantity', 'Unit price', 'Line total', 'Supplier comment'].map((label) => <th key={label}>{label}</th>)}</tr></thead>
                  <tbody>{quote.items.map((item, index) => <tr key={`${item.itemName}-${index}`}>
                    <td>{item.itemName}</td><td>{item.quantity} {item.unit}</td><td>{currency(item.unitPrice)}</td>
                    <td className="font-bold">{currency(item.lineTotal)}</td><td className="whitespace-pre-wrap">{item.comment || '—'}</td>
                  </tr>)}</tbody>
                </table></TableScroll>}
              </div>)}</div>
              {!detail.sourceDocuments.quotations.length && <p className="mt-2 text-xs text-black">No supplier responses were submitted.</p>}
            </section>
            <section className="mt-4 rounded-xl border border-brand p-4">
              <h3 className="text-sm font-extrabold">Committee answers ({detail.sourceDocuments.committeeReviews.length})</h3>
              {detail.sourceDocuments.committeeReviews.length ? <div className="mt-3 space-y-3">{detail.sourceDocuments.committeeReviews.map((review) => <div key={review.id} className="rounded-lg border border-brand p-3">
                <h4 className="text-xs font-extrabold">{review.recipientName} · {review.recipientEmail}</h4>
                <p className="mt-1 text-[10px] text-black">{review.status} · Submitted {dateTimeLabel(review.submittedAt)}</p>
                {review.decisions.length ? <ul className="mt-2 space-y-2">{review.decisions.map((decision) => <li key={`${review.id}-${decision.supplierId}`} className="rounded-lg bg-brand/5 p-2 text-xs">
                  <strong>{decision.supplier}: {decision.decision}</strong>{decision.reason ? ` — ${decision.reason}` : ''}
                </li>)}</ul> : <p className="mt-2 text-xs text-black">No supplier decisions were submitted.</p>}
              </div>)}</div> : <p className="mt-2 text-xs text-black">No committee answers were recorded.</p>}
            </section>
          </div>
        </div>
      </div>}
    </div>;
  }

  return <section className="rounded-xl border border-brand bg-white">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-subtle px-5 py-4">
      <h2 className="text-sm font-extrabold text-black">Purchase orders awaiting your approval</h2>
      <button type="button" onClick={load} className={secondaryButtonClass()}><RefreshCw size={14} />Refresh</button>
    </header>
    <div className="space-y-4 p-5">
      <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search PO, supplier, request or status" className="field max-w-md bg-white" />
      {error && <ErrorState message={error} />}
      {loading ? <LoadingState label="Loading approvals…" />
        : !filtered.length ? <EmptyState title="No purchase orders to approve" description="Purchase orders sent to you by Procurement will appear here." />
          : <TableScroll minWidth={900}><table className="w-full text-left text-xs">
            <thead className="border-b border-subtle text-[10px] uppercase"><tr>{['PO', 'Supplier', 'Original request', 'Sent by', 'Sent', 'Delivery', 'Status', 'Action'].map((head) => <th key={head} className="px-3 py-3">{head}</th>)}</tr></thead>
            <tbody className="divide-y divide-subtle">{filtered.map((item) => <tr key={item.id}>
              <td className="px-3 py-3 font-bold">{item.poReference}</td>
              <td className="px-3 py-3">{item.supplier || '—'}</td>
              <td className="px-3 py-3">{item.requisitionDisplayReference || '—'}</td>
              <td className="px-3 py-3">{item.senderName}</td>
              <td className="px-3 py-3 whitespace-nowrap">{dateTimeLabel(item.sentAt)}</td>
              <td className="px-3 py-3 whitespace-nowrap">{item.deliveryDate ? dateLabel(item.deliveryDate) : '—'}</td>
              <td className="px-3 py-3"><StatusBadge value={item.status} /></td>
              <td className="px-3 py-3"><ViewButton onClick={() => openApproval(item.id)}>
                {item.status === 'Pending' ? 'Review' : 'View'}
              </ViewButton></td>
            </tr>)}</tbody>
          </table></TableScroll>}
    </div>
  </section>;
}
