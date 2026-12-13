import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, CheckCircle2, RefreshCw, XCircle } from 'lucide-react';
import StatusBadge from '../ui/StatusBadge.jsx';
import SignatureUpload from '../ui/SignatureUpload.jsx';
import { dateLabel, dateTimeLabel } from '../../utils/format.js';
import { useSavedSignature } from '../../utils/savedSignature.js';
import { EmptyState, ErrorState, KeyValue, LoadingState, TableScroll, primaryButtonClass, secondaryButtonClass } from './PortalUi.jsx';

// Purchase orders sent to the signed-in Head of Department for approval. A
// decision is recorded here, in the portal, with a reason and the approver's
// signature; an approved order is then sent to the supplier automatically.
export default function PurchaseOrderApprovalsPage({ portalApi, initial = [], query = {} }) {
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

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const response = await portalApi.getMyPoApprovals();
      setApprovals(response.approvals || []);
    } catch (exception) {
      setError(exception.message || 'The approvals could not be loaded.');
    } finally { setLoading(false); }
  }, [portalApi]);

  useEffect(() => { if (!Array.isArray(initial)) load(); }, [initial, load]);

  const openApproval = useCallback(async (id) => {
    setDetailLoading(true); setError(''); setNotice(''); setReason(''); setPending('');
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
    `${item.poReference} ${item.supplier || ''} ${item.senderName || ''} ${item.requisitionReference || ''} ${item.status}`
      .toLowerCase().includes(search.trim().toLowerCase())
  );

  if (detailLoading) return <LoadingState label="Opening purchase order…" />;

  if (detail) {
    const order = detail.purchaseOrder || {};
    const items = Array.isArray(order.items) ? order.items : [];
    const open = detail.status === 'Pending';
    return <div className="space-y-5">
      <button type="button" onClick={() => { setDetail(null); setNotice(''); setError(''); }}
        className="inline-flex items-center gap-2 text-sm font-bold text-black hover:underline"><ArrowLeft size={16} /> Back to approvals</button>
      <section className="rounded-xl border border-brand bg-white">
        <header className="border-b border-subtle px-5 py-4">
          <h2 className="text-sm font-extrabold text-black">Purchase order {order.reference || detail.purchaseOrder?.reference || ''}</h2>
          <p className="mt-1 text-xs text-black">Sent by {detail.sender?.name || 'Procurement'} on {dateTimeLabel(detail.sentAt)}</p>
        </header>
        <div className="space-y-6 p-5">
          {error && <ErrorState message={error} />}
          {notice && <p role="status" className="rounded-lg border border-brand bg-white px-3 py-2 text-xs font-semibold text-black">{notice}</p>}
          <div className="grid gap-8 lg:grid-cols-2">
            <section>
              <h3 className="mb-3 text-xs font-extrabold uppercase tracking-wide">Purchase order details</h3>
              <dl className="grid gap-5 sm:grid-cols-2">
                <KeyValue label="Reference">{order.reference}</KeyValue>
                <KeyValue label="Supplier">{order.supplier || order.supplierName}</KeyValue>
                <KeyValue label="Original request">{order.requisitionDisplayReference || order.requisition}</KeyValue>
                <KeyValue label="Delivery date">{order.deliveryDate ? dateLabel(order.deliveryDate) : '—'}</KeyValue>
                <KeyValue label="Type">{order.type || 'Standard'}</KeyValue>
                <KeyValue label="Order status"><StatusBadge value={order.status} /></KeyValue>
              </dl>
            </section>
            <section>
              <h3 className="mb-3 text-xs font-extrabold uppercase tracking-wide">Approval request</h3>
              <dl className="grid gap-5 sm:grid-cols-2">
                <KeyValue label="Request status"><StatusBadge value={detail.status} /></KeyValue>
                <KeyValue label="Sent by">{detail.sender?.name}</KeyValue>
                <KeyValue label="Sent on">{dateTimeLabel(detail.sentAt)}</KeyValue>
                <KeyValue label="Link expires">{dateTimeLabel(detail.expiresAt)}</KeyValue>
                {detail.message && <KeyValue label="Message from Procurement" className="sm:col-span-2">{detail.message}</KeyValue>}
                {detail.decidedAt && <KeyValue label="Decided on">{dateTimeLabel(detail.decidedAt)}</KeyValue>}
                {detail.decisionComment && <KeyValue label="Reason" className="sm:col-span-2">{detail.decisionComment}</KeyValue>}
              </dl>
            </section>
          </div>
          <section>
            <h3 className="mb-3 text-xs font-extrabold uppercase tracking-wide">Ordered items</h3>
            {items.length ? <TableScroll minWidth={600}>
              <table className="w-full border-collapse border border-brand text-left text-xs">
                <thead className="text-[10px] uppercase"><tr>{['#', 'Item', 'Description', 'Quantity', 'Unit'].map((head) =>
                  <th key={head} className="border border-brand px-3 py-2 font-extrabold">{head}</th>)}</tr></thead>
                <tbody>{items.map((item, index) => <tr key={item.id || index}>
                  <td className="border border-brand px-3 py-2">{index + 1}</td>
                  <td className="border border-brand px-3 py-2 font-bold">{item.itemName || item.name || '—'}</td>
                  <td className="border border-brand px-3 py-2">{item.description || '—'}</td>
                  <td className="border border-brand px-3 py-2">{item.quantity ?? '—'}</td>
                  <td className="border border-brand px-3 py-2">{item.unit || '—'}</td>
                </tr>)}</tbody>
              </table>
            </TableScroll> : <p className="text-xs text-black">No items recorded.</p>}
          </section>
          {open && <section className="space-y-3">
            <h3 className="text-xs font-extrabold uppercase tracking-wide">Your decision</h3>
            <label className="block text-xs font-bold">Reason (required for approval and rejection)
              <textarea rows="3" value={reason} onChange={(event) => { setReason(event.target.value); setError(''); }}
                placeholder="Explain your decision…" className="field mt-1 h-auto py-2" />
            </label>
            <SignatureUpload label="Approved by" value={signature} onChange={setSignature} disabled={busy} />
            <p className="text-[10px] text-black">Your signature is printed on the Approved by line of the official purchase order. It is saved on your account and reused next time.</p>
            {!pending ? <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy} onClick={() => setPending('Approved')} className={primaryButtonClass()}><CheckCircle2 size={14} />Approve</button>
              <button type="button" disabled={busy} onClick={() => setPending('Rejected')} className={secondaryButtonClass()}><XCircle size={14} />Reject</button>
            </div> : <div className="space-y-3 rounded-lg border border-brand bg-white p-4 text-xs">
              <strong>{pending === 'Approved' ? 'Confirm approval' : 'Confirm rejection'}</strong>
              <p className="text-black">{pending === 'Approved'
                ? 'The purchase order will be marked approved, Procurement will be notified, and the signed order will be sent to the supplier automatically.'
                : 'The purchase order will be rejected and Procurement will be told your reason.'}</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={busy} onClick={() => decide(pending)} className={primaryButtonClass()}>
                  {busy ? 'Recording…' : `Confirm ${pending === 'Approved' ? 'approval' : 'rejection'}`}
                </button>
                <button type="button" disabled={busy} onClick={() => setPending('')} className={secondaryButtonClass()}>Back</button>
              </div>
            </div>}
          </section>}
        </div>
      </section>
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
              <td className="px-3 py-3">{item.requisitionReference || '—'}</td>
              <td className="px-3 py-3">{item.senderName}</td>
              <td className="px-3 py-3 whitespace-nowrap">{dateTimeLabel(item.sentAt)}</td>
              <td className="px-3 py-3 whitespace-nowrap">{item.deliveryDate ? dateLabel(item.deliveryDate) : '—'}</td>
              <td className="px-3 py-3"><StatusBadge value={item.status} /></td>
              <td className="px-3 py-3"><button type="button" onClick={() => openApproval(item.id)} className="text-xs font-bold text-black underline">
                {item.status === 'Pending' ? 'Review' : 'View'}
              </button></td>
            </tr>)}</tbody>
          </table></TableScroll>}
    </div>
  </section>;
}
