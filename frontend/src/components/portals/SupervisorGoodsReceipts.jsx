import { useEffect, useState } from 'react';
import { Check, ClipboardList, RotateCw } from 'lucide-react';
import PageCard, { EmptyState, ErrorMessage } from '../ui/PageCard.jsx';
import SignatureUpload from '../ui/SignatureUpload.jsx';
import { dateLabel } from '../../utils/format.js';

const buttonClass = 'inline-flex min-h-9 items-center justify-center gap-2 rounded-lg bg-brand px-4 py-2 text-xs font-bold text-black transition-colors hover:bg-accent-tint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50';

export default function SupervisorGoodsReceipts({ portalApi }) {
  const [receipts, setReceipts] = useState([]);
  const [signatures, setSignatures] = useState({});
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState('');

  async function loadReceipts() {
    setError('');
    try {
      const result = await portalApi.getSupervisorGoodsReceipts();
      setReceipts(result.goodsReceipts || []);
    } catch (exception) {
      setError(exception.message || 'Could not load Good Received Notes.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void loadReceipts(); }, []);

  async function returnReceipt(receipt) {
    const signature = signatures[receipt.id];
    if (!signature) {
      setError('Upload your signature before returning the Good Received Note.');
      return;
    }
    setBusyId(receipt.id);
    setError('');
    try {
      await portalApi.signSupervisorGoodsReceipt(receipt.id, signature);
      setSignatures((current) => ({ ...current, [receipt.id]: null }));
      await loadReceipts();
    } catch (exception) {
      setError(exception.message || 'Could not return the signed Good Received Note.');
    } finally {
      setBusyId(null);
    }
  }

  return <PageCard
    title="Good Received Notes"
    description="Review notes for your department, add your signature, and return them to Procurement."
    action={<button type="button" onClick={() => void loadReceipts()} disabled={loading}
      className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-brand bg-white px-3 py-2 text-xs font-bold text-black disabled:opacity-50">
      <RotateCw size={14} aria-hidden="true" />Refresh
    </button>}
  >
    <ErrorMessage>{error}</ErrorMessage>
    {loading ? <p role="status" className="p-6 text-sm text-black">Loading Good Received Notes…</p>
      : receipts.length ? <div className="space-y-4">
        {receipts.map((receipt) => {
          const awaitingSignature = receipt.signatureWorkflowStatus === 'Pending supervisor';
          return <article key={receipt.id} className="rounded-xl border border-brand bg-white p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-extrabold text-black">{receipt.reference}</h2>
                <p className="mt-1 text-xs text-black">
                  PO {receipt.purchaseOrder || '—'} · {receipt.supplier || receipt.suppliedBy || 'Supplier not recorded'}
                </p>
                <p className="mt-1 text-[11px] text-black">
                  {receipt.receivingDepartment || 'Department not recorded'} · {receipt.grnDate ? dateLabel(receipt.grnDate) : 'Date not recorded'}
                </p>
              </div>
              <span className="rounded-full border border-brand bg-white px-3 py-1 text-[10px] font-bold text-black">
                {receipt.signatureWorkflowStatus}
              </span>
            </div>

            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[420px] text-left text-xs">
                <thead className="border-b border-subtle text-[10px] uppercase tracking-wide text-black">
                  <tr>{['Item', 'Quantity', 'Receiving remarks'].map((heading) =>
                    <th key={heading} className="px-2 py-2 font-extrabold">{heading}</th>)}</tr>
                </thead>
                <tbody className="divide-y divide-subtle">
                  {receipt.items.map((item, index) => <tr key={`${receipt.id}-${index}`}>
                    <td className="px-2 py-2 font-semibold text-black">{item.itemName}</td>
                    <td className="px-2 py-2 text-black">{item.quantity}</td>
                    <td className="px-2 py-2 text-black">{item.comment || '—'}</td>
                  </tr>)}
                </tbody>
              </table>
            </div>

            {receipt.receivedSignature || receipt.verifiedSignature ? <div className="mt-4 grid gap-3 sm:grid-cols-2">
              {receipt.receivedSignature && <div>
                <h3 className="mb-1 text-[10px] font-bold text-black">Received by · {receipt.receivedByName || 'Name not recorded'}</h3>
                <img src={receipt.receivedSignature} alt="Received by signature" className="max-h-16 max-w-full object-contain" />
              </div>}
              {receipt.verifiedSignature && <div>
                <h3 className="mb-1 text-[10px] font-bold text-black">Verified by · {receipt.verifiedByName || 'Name not recorded'}</h3>
                <img src={receipt.verifiedSignature} alt="Verified by signature" className="max-h-16 max-w-full object-contain" />
              </div>}
            </div> : null}

            {awaitingSignature ? <div className="mt-4 space-y-3 border-t border-subtle pt-4">
              <SignatureUpload label="Supervisor signature" value={signatures[receipt.id] || null}
                onChange={(value) => setSignatures((current) => ({ ...current, [receipt.id]: value }))}
                disabled={busyId === receipt.id} />
              <button type="button" onClick={() => void returnReceipt(receipt)}
                disabled={!signatures[receipt.id] || busyId === receipt.id} className={buttonClass}>
                <Check size={14} aria-hidden="true" />
                {busyId === receipt.id ? 'Returning…' : 'Sign and return to Procurement'}
              </button>
            </div> : receipt.signatureWorkflowStatus === 'Pending procurement'
              ? <p className="mt-4 text-xs font-semibold text-black">Your signature was returned. Procurement will add its signature next.</p>
              : <p className="mt-4 text-xs font-semibold text-black">This note has been signed by both your department and Procurement.</p>}
          </article>;
        })}
      </div> : <EmptyState>
        <div className="flex min-h-[220px] flex-col items-center justify-center px-6 py-10 text-center">
          <span className="grid h-12 w-12 place-items-center rounded-2xl border border-brand bg-white text-black">
            <ClipboardList size={22} strokeWidth={1.7} aria-hidden="true" />
          </span>
          <h2 className="mt-4 text-sm font-bold text-black">No Good Received Notes to review</h2>
          <p className="mt-1 max-w-md text-xs leading-5 text-black">
            Notes for your department will appear here after Procurement records a delivery.
          </p>
        </div>
      </EmptyState>}
  </PageCard>;
}
