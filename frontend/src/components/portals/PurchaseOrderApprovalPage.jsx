import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle, CheckCircle2, FileText, Loader2, LockKeyhole, Mail,
  ShieldCheck, X, XCircle
} from 'lucide-react';
import PublicPrintToolbar from '../ui/PublicPrintToolbar.jsx';
import StatusBadge from '../ui/StatusBadge.jsx';
import SignatureUpload from '../ui/SignatureUpload.jsx';
import PurchaseOrderDocument from '../documents/PurchaseOrderDocument.jsx';
import SupplierPricingAwardSummary from '../documents/SupplierPricingAwardSummary.jsx';
import { api } from '../../services/api.js';
import { roleLabel } from '../../utils/access.js';
import { currency, dateTimeLabel } from '../../utils/format.js';

function Meta({ label, value }) {
  return <div className="rounded-lg border border-brand bg-white p-3">
    <dt className="text-[10px] font-bold uppercase tracking-wide text-black">{label}</dt>
    <dd className="mt-1 break-words text-xs font-semibold text-black">{value || '—'}</dd>
  </div>;
}

export default function PurchaseOrderApprovalPage({ token }) {
  const [approval, setApproval] = useState(null);
  const [loading, setLoading] = useState(true);
  const [needsLogin, setNeedsLogin] = useState(false);
  const [loginNotice, setLoginNotice] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [emailWarning, setEmailWarning] = useState('');
  const [login, setLogin] = useState({ email: '', password: '' });
  const [pendingDecision, setPendingDecision] = useState('');
  const [comment, setComment] = useState('');
  const [approvedSignature, setApprovedSignature] = useState('');
  const [busy, setBusy] = useState(false);
  const [documentsOpen, setDocumentsOpen] = useState(false);

  const load = useCallback(async () => {
    if (!token) { setError('This approval link is missing its access token.'); setLoading(false); return; }
    setLoading(true); setError(''); setNeedsLogin(false); setLoginNotice('');
    try {
      const response = await api(`/purchase-order-approvals/${encodeURIComponent(token)}`);
      setApproval(response.approval);
      setApprovedSignature(response.approval?.purchaseOrder?.approvedSignature || '');
    } catch (exception) {
      if ([401, 403].includes(exception.status)) {
        setNeedsLogin(true);
        setLoginNotice(exception.status === 403
          ? 'This link is reserved for another registered user. Sign in with the intended recipient account.'
          : 'Sign in with the intended recipient account to review this purchase order.');
      } else {
        setError(exception.message || 'This approval link could not be opened.');
      }
    } finally { setLoading(false); }
  }, [token]);

  useEffect(() => { load(); }, [load]);

  async function signIn(event) {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      const result = await api('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: login.email, password: login.password })
      });
      localStorage.setItem('pims-token', result.token);
      setLogin({ email: '', password: '' });
      await load();
    } catch (exception) {
      setError(exception.message || 'Sign in failed.');
    } finally { setBusy(false); }
  }

  async function decide() {
    const decision = pendingDecision;
    if (!decision) return;
    if (!comment.trim()) { setError(decision === 'Rejected' ? 'A rejection reason is required.' : 'An approval reason is required.'); return; }
    if (decision === 'Approved' && !approvedSignature) { setError('Upload the Approved by signature image before approving.'); return; }
    setBusy(true); setError(''); setNotice(''); setEmailWarning('');
    try {
      const result = await api(`/purchase-order-approvals/${encodeURIComponent(token)}/decision`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          comment: comment.trim(),
          ...(decision === 'Approved' ? { signature: approvedSignature } : {})
        })
      });
      setApproval(result.approval);
      setPendingDecision('');
      setComment('');
      setApprovedSignature(result.approval?.purchaseOrder?.approvedSignature || approvedSignature);
      setNotice(result.message || 'Your decision has been recorded.');
      if (result.emailDelivery && !result.emailDelivery.ok) {
        setEmailWarning(result.emailDelivery.error?.message || result.emailDelivery.reason || 'The sender could not be notified by email.');
      }
    } catch (exception) {
      setError(exception.message || 'The decision could not be recorded.');
    } finally { setBusy(false); }
  }

  const canDecide = approval && approval.status === 'Pending' && approval.purchaseOrder?.status === 'Pending approval';
  const decided = approval && ['Approved', 'Rejected'].includes(approval.status);

  return <div className="min-h-screen bg-canvas">
    <header className="no-print border-b bg-white">
      <div className="flex w-full max-w-none flex-wrap items-center justify-between gap-3 px-4 py-4">
        <span className="rounded-full bg-white px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-black">Secure approval link</span>
      </div>
    </header>

    <main className="w-full max-w-none space-y-5 px-4 py-8">
      {loading && <div className="flex items-center justify-center gap-2 rounded-xl border bg-white p-10 text-sm text-black"><Loader2 size={16} className="animate-spin" />Opening secure purchase order…</div>}
      {!loading && error && <div className="flex items-start gap-2 rounded-xl border border-brand bg-white p-5 text-sm font-semibold text-black"><AlertCircle size={17} className="mt-0.5 shrink-0" />{error}</div>}
      {!loading && notice && <div className="flex items-start gap-2 rounded-xl border border-brand bg-white p-5 text-sm font-semibold text-black"><CheckCircle2 size={17} className="mt-0.5 shrink-0" />{notice}</div>}
      {!loading && emailWarning && <div className="flex items-start gap-2 rounded-xl border border-brand bg-white p-5 text-xs text-black"><AlertCircle size={16} className="mt-0.5 shrink-0" /><span><strong>Email notice:</strong> {emailWarning}</span></div>}

      {!loading && needsLogin && <section className="mx-auto max-w-lg rounded-xl border border-brand bg-white p-6">
        <div className="flex items-center gap-2 text-black"><LockKeyhole size={18} /><h1 className="display-font text-xl font-extrabold">Sign in to review</h1></div>
        <p className="mt-2 text-sm leading-6 text-black">{loginNotice}</p>
        <form onSubmit={signIn} className="mt-5 space-y-4">
          <label className="block text-xs font-bold">Registered email
            <input required type="email" value={login.email} onChange={(event) => setLogin({ ...login, email: event.target.value })} className="field mt-1" />
          </label>
          <label className="block text-xs font-bold">Password
            <input required type="password" value={login.password} onChange={(event) => setLogin({ ...login, password: event.target.value })} className="field mt-1" />
          </label>
          <button disabled={busy} className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-brand px-4 py-2.5 text-xs font-bold text-black disabled:opacity-60">
            {busy ? <Loader2 size={14} className="animate-spin" /> : <LockKeyhole size={14} />}
            {busy ? 'Signing in…' : 'Sign in and continue'}
          </button>
        </form>
      </section>}

      {!loading && approval && <>
        <PublicPrintToolbar
          title="Purchase order approval"
          reference={approval.purchaseOrder.reference}
          label="Print approval"
          note="Print the signed-link purchase order and approval decision for your records."
        />
        <section className="rounded-xl border border-brand bg-white p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="text-[10px] font-extrabold uppercase tracking-widest text-black">Purchase order review</p>
              <h1 className="display-font mt-1 text-2xl font-extrabold text-black">{approval.purchaseOrder.reference}</h1>
              <p className="mt-1 text-sm text-black">Sent to {approval.recipient.name} · {approval.recipient.roleLabel || roleLabel(approval.recipient.role)}</p>
            </div>
            <div className="text-right">
              <StatusBadge value={approval.purchaseOrder.status} />
              <p className="mt-2 text-[10px] text-black">Approval request: {approval.status}</p>
            </div>
          </div>
          <dl className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Meta label="Prepared By" value={approval.purchaseOrder.preparedBy} />
            <Meta label="Current Approval Status" value={approval.purchaseOrder.status} />
            <Meta label="Awarded RFQ" value={approval.purchaseOrder.rfq} />
            <Meta label="Sender" value={approval.sender.name} />
            <Meta label="Date sent" value={dateTimeLabel(approval.sentAt)} />
            <Meta label="Optional message from sender" value={approval.message} />
          </dl>
          {approval.message && <p className="mt-4 rounded-lg border border-brand bg-white p-4 text-sm italic leading-6 text-black">“{approval.message}”</p>}
        </section>

        <section className="rounded-xl border border-brand bg-white">
          <div className="no-print flex flex-wrap items-center justify-between gap-3 border-b px-5 py-4">
            <div className="flex items-center gap-2"><FileText size={16} className="text-black" /><h2 className="text-sm font-extrabold">Official purchase order</h2></div>
            {approval.sourceDocuments && <button type="button" onClick={() => setDocumentsOpen(true)}
              className="inline-flex items-center gap-2 rounded-lg border border-brand bg-white px-3 py-2 text-xs font-bold text-black">
              <FileText size={14} />View RFQ, supplier responses & request
            </button>}
          </div>
          <div className="space-y-4 overflow-x-auto p-3 sm:p-5">
            <SupplierPricingAwardSummary award={approval.purchaseOrder.supplierPricingAward} />
            <PurchaseOrderDocument order={approval.purchaseOrder} />
          </div>
        </section>

        {documentsOpen && approval.sourceDocuments && <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/40 p-3 sm:p-6" role="dialog" aria-modal="true"
          aria-label="RFQ and request documents">
          <div className="flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-brand bg-white">
            <div className="no-print flex items-center justify-between border-b border-brand px-5 py-4">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-black">Supporting documents</p>
                <h2 className="text-lg font-extrabold">RFQ, supplier responses & request form</h2>
              </div>
              <button type="button" onClick={() => setDocumentsOpen(false)} aria-label="Close documents"
                className="rounded-lg p-2 hover:bg-brand/10"><X size={18} /></button>
            </div>
            <div className="overflow-y-auto p-4 sm:p-6">
              <section className="rounded-xl border border-brand p-4">
                <h3 className="text-sm font-extrabold">Request form · {approval.sourceDocuments.rfq.requisitionReference}</h3>
                <dl className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  <Meta label="Request title" value={approval.sourceDocuments.rfq.title} />
                  <Meta label="Requester" value={approval.sourceDocuments.rfq.requester} />
                  <Meta label="Department" value={approval.sourceDocuments.rfq.department} />
                  <Meta label="Location" value={approval.sourceDocuments.rfq.location} />
                  <Meta label="Destination" value={approval.sourceDocuments.rfq.requestedDestination} />
                  <Meta label="Request type" value={approval.sourceDocuments.rfq.requestType} />
                  <Meta label="Priority" value={approval.sourceDocuments.rfq.priority} />
                  <Meta label="Required by" value={dateTimeLabel(approval.sourceDocuments.rfq.requiredBy)} />
                  <Meta label="Submitted" value={dateTimeLabel(approval.sourceDocuments.rfq.requisitionSubmittedAt)} />
                </dl>
                {approval.sourceDocuments.rfq.justification && <p className="mt-3 whitespace-pre-wrap text-xs leading-5 text-black"><strong>Justification:</strong> {approval.sourceDocuments.rfq.justification}</p>}
                <h4 className="mt-4 text-xs font-extrabold">Items</h4>
                <div className="mt-2 overflow-x-auto">
                  <table className="official-table">
                    <thead><tr>{['Item', 'Description', 'Quantity'].map((label) => <th key={label}>{label}</th>)}</tr></thead>
                    <tbody>{approval.sourceDocuments.requisitionItems.map((item, index) => <tr key={`${item.itemName}-${index}`}>
                      <td className="font-semibold">{item.itemName}</td><td>{item.description || '—'}</td><td>{item.quantity} {item.unit}</td>
                    </tr>)}</tbody>
                  </table>
                </div>
              </section>

              <section className="mt-4 rounded-xl border border-brand p-4">
                <h3 className="text-sm font-extrabold">RFQ · {approval.sourceDocuments.rfq.reference}</h3>
                <dl className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <Meta label="Status" value={approval.sourceDocuments.rfq.status} />
                  <Meta label="Issued" value={dateTimeLabel(approval.sourceDocuments.rfq.issuedAt)} />
                  <Meta label="Response deadline" value={dateTimeLabel(approval.sourceDocuments.rfq.dueDate)} />
                  <Meta label="Requisition" value={approval.sourceDocuments.rfq.requisitionReference} />
                </dl>
                {approval.sourceDocuments.rfq.message && <p className="mt-3 whitespace-pre-wrap text-xs leading-5 text-black"><strong>Procurement message:</strong> {approval.sourceDocuments.rfq.message}</p>}
                {approval.sourceDocuments.rfq.instructions && <p className="mt-2 whitespace-pre-wrap text-xs leading-5 text-black"><strong>Instructions:</strong> {approval.sourceDocuments.rfq.instructions}</p>}
              </section>

              <section className="mt-4 rounded-xl border border-brand p-4">
                <h3 className="text-sm font-extrabold">Supplier responses ({approval.sourceDocuments.quotations.length})</h3>
                <div className="mt-3 space-y-3">
                  {approval.sourceDocuments.quotations.map((quote) => <div key={quote.id} className="rounded-lg border border-brand p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-xs font-extrabold">{quote.supplier}</h4>
                      <span className="text-[10px] text-black">{quote.selected ? 'Selected supplier' : 'Submitted'} · {dateTimeLabel(quote.submittedAt)}</span>
                    </div>
                    <dl className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                      <Meta label="Amount" value={currency(quote.amount)} />
                      <Meta label="Delivery days" value={quote.deliveryDays} />
                      <Meta label="Delivery date" value={dateTimeLabel(quote.deliveryDate)} />
                      <Meta label="Company" value={quote.company} />
                      <Meta label="Supplier contact" value={quote.supplierContact} />
                      <Meta label="Supplier email" value={quote.supplierEmail} />
                      <Meta label="Supplier phone" value={quote.supplierPhone} />
                      <Meta label="Notes" value={quote.notes} />
                    </dl>
                    {quote.items.length > 0 && <div className="mt-3 overflow-x-auto">
                      <table className="official-table">
                        <thead><tr>{['Item', 'Quantity', 'Unit price', 'Line total', 'Supplier comment'].map((label) => <th key={label}>{label}</th>)}</tr></thead>
                        <tbody>{quote.items.map((item, index) => <tr key={`${item.itemName}-${index}`}>
                          <td>{item.itemName}</td><td>{item.quantity} {item.unit}</td><td>{currency(item.unitPrice)}</td>
                          <td className="font-bold">{currency(item.lineTotal)}</td><td className="whitespace-pre-wrap">{item.comment || '—'}</td>
                        </tr>)}</tbody>
                      </table>
                    </div>}
                  </div>)}
                  {!approval.sourceDocuments.quotations.length && <p className="text-xs text-black">No supplier responses were submitted.</p>}
                </div>
              </section>

              <section className="mt-4 rounded-xl border border-brand p-4">
                <h3 className="text-sm font-extrabold">Committee answers ({approval.sourceDocuments.committeeReviews.length})</h3>
                {approval.sourceDocuments.committeeReviews.length ? <div className="mt-3 space-y-3">
                  {approval.sourceDocuments.committeeReviews.map((review) => <div key={review.id} className="rounded-lg border border-brand p-3">
                    <h4 className="text-xs font-extrabold">{review.recipientName} · {review.recipientEmail}</h4>
                    <p className="mt-1 text-[10px] text-black">{review.status} · Submitted {dateTimeLabel(review.submittedAt)}</p>
                    {review.decisions.length ? <ul className="mt-2 space-y-2">{review.decisions.map((decision) => <li key={`${review.id}-${decision.supplierId}`} className="rounded-lg bg-brand/5 p-2 text-xs">
                      <strong>{decision.supplier}: {decision.decision}</strong>{decision.reason ? ` — ${decision.reason}` : ''}
                    </li>)}</ul> : <p className="mt-2 text-xs text-black">No supplier decisions were submitted.</p>}
                  </div>)}
                </div> : <p className="mt-2 text-xs text-black">No committee answers were recorded.</p>}
              </section>
            </div>
          </div>
        </div>}

        <section className="no-print rounded-xl border border-brand bg-white p-5 sm:p-6">
          {canDecide ? <>
            <div className="flex items-start gap-2 text-black"><ShieldCheck size={18} className="mt-0.5" />
              <div><h2 className="text-sm font-extrabold">Record your decision</h2><p className="mt-1 text-xs text-black">Your decision updates the original purchase order immediately.</p></div>
            </div>
            {!pendingDecision ? <div className="mt-5 flex flex-wrap gap-2">
              <button type="button" onClick={() => { setPendingDecision('Approved'); setError(''); }}
                className="inline-flex items-center gap-2 rounded-lg bg-brand px-4 py-2.5 text-xs font-bold text-black hover:bg-brand">
                <CheckCircle2 size={15} />Approve
              </button>
              <button type="button" onClick={() => { setPendingDecision('Rejected'); setError(''); }}
                className="inline-flex items-center gap-2 rounded-lg border border-brand bg-white px-4 py-2.5 text-xs font-bold text-black hover:bg-white">
                <XCircle size={15} />Reject
              </button>
            </div> : <div className="mt-5 max-w-2xl space-y-4">
              <div className="rounded-lg border border-brand bg-white p-4 text-xs">
                <strong>{pendingDecision === 'Approved' ? 'Confirm approval' : 'Confirm rejection'}</strong>
                <p className="mt-1 leading-5 text-black">{pendingDecision === 'Approved'
                  ? 'You are approving this purchase order. A confirmation will be sent to the sender.'
                  : 'You are rejecting this purchase order. A reason is required and will be sent to the sender.'}</p>
              </div>
              <label className="block text-xs font-bold">{pendingDecision === 'Approved' ? 'Approval reason *' : 'Rejection reason *'}
                <textarea rows="3" value={comment} onChange={(event) => { setComment(event.target.value); setError(''); }}
                  placeholder={pendingDecision === 'Approved' ? 'Explain why this purchase order is approved…' : 'Explain why this purchase order is being rejected…'}

                  className="field mt-1 h-auto py-2" />
              </label>
              {pendingDecision === 'Approved' && <div>
                <SignatureUpload label="Approved by" value={approvedSignature} onChange={setApprovedSignature} disabled={busy} />
                <p className="mt-1 text-[10px] text-black">Your uploaded image is printed on the Approved by line of the official purchase order.</p>
              </div>}
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={decide} disabled={busy}
                  className={`inline-flex items-center gap-2 rounded-lg px-4 py-2.5 text-xs font-bold text-black disabled:opacity-60 ${pendingDecision === 'Approved' ? 'bg-brand' : 'bg-brand'}`}>
                  {busy ? <Loader2 size={14} className="animate-spin" /> : <Mail size={14} />}
                  {busy ? 'Recording…' : `Confirm ${pendingDecision === 'Approved' ? 'approval' : 'rejection'}`}
                </button>
                <button type="button" onClick={() => { setPendingDecision(''); setComment(''); setError(''); }} disabled={busy}
                  className="rounded-lg border border-brand px-4 py-2.5 text-xs font-bold disabled:opacity-50">Cancel</button>
              </div>
            </div>}
          </> : <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-extrabold">Decision recorded</h2>
              <p className="mt-1 text-xs text-black">
                {approval.status} by {approval.recipient.name}
                {approval.decidedAt ? ` on ${dateTimeLabel(approval.decidedAt)}` : ''}
                {approval.decisionComment ? ` · “${approval.decisionComment}”` : ''}
              </p>
            </div>
            <Mail size={18} className="text-black" />
          </div>}
        </section>
      </>}
    </main>
  </div>;
}
