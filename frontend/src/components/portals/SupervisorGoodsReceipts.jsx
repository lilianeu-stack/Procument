import { useEffect, useState } from 'react';
import { Check, ClipboardList, RotateCw } from 'lucide-react';
import PageCard, { EmptyState, ErrorMessage } from '../ui/PageCard.jsx';
import SignatureUpload from '../ui/SignatureUpload.jsx';
import {
  DocumentField, DocumentHeader, DocumentInfo, DocumentSection, DocumentTitle
} from '../documents/DocumentTemplate.jsx';
import { dateLabel } from '../../utils/format.js';

const buttonClass = 'inline-flex min-h-9 items-center justify-center gap-2 rounded-lg bg-brand px-4 py-2 text-xs font-bold text-black transition-colors hover:bg-accent-tint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50';

function signatureStatusLabel(status) {
  if (status === 'Pending supervisor') return 'Pending for Reviewer signature';
  if (status === 'Pending procurement') return 'Pending for Procurement signature';
  if (status === 'Completed') return 'Completed';
  return status;
}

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
          return <div key={receipt.id} className="space-y-4">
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
                  <thead>
                    <tr>{['Item', 'Quantity', 'Unit', 'Receiving remarks'].map((heading) =>
                      <th key={heading}>{heading}</th>)}</tr>
                  </thead>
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

              {receipt.receivedSignature || receipt.verifiedSignature ? <DocumentSection title="Recorded signatures">
                <div className="grid gap-3 sm:grid-cols-2">
                  {receipt.receivedSignature && <div>
                    <h3 className="official-label">Received by · {receipt.receivedByName || 'Name not recorded'}</h3>
                    <img src={receipt.receivedSignature} alt="Received by signature" className="max-h-16 max-w-full object-contain" />
                  </div>}
                  {receipt.verifiedSignature && <div>
                    <h3 className="official-label">Verified by · {receipt.verifiedByName || 'Name not recorded'}</h3>
                    <img src={receipt.verifiedSignature} alt="Verified by signature" className="max-h-16 max-w-full object-contain" />
                  </div>}
                </div>
              </DocumentSection> : null}

              {awaitingSignature && <DocumentSection title="Verified by signature">
                <SignatureUpload label="Upload signature image" value={signatures[receipt.id] || null}
                  onChange={(value) => setSignatures((current) => ({ ...current, [receipt.id]: value }))}
                  disabled={busyId === receipt.id} />
              </DocumentSection>}
            </article>

            {awaitingSignature ? <div className="mx-auto flex max-w-[210mm] justify-end border-t border-subtle pt-4">
              <button type="button" onClick={() => void returnReceipt(receipt)}
                disabled={!signatures[receipt.id] || busyId === receipt.id} className={buttonClass}>
                <Check size={14} aria-hidden="true" />
                {busyId === receipt.id ? 'Returning…' : 'Sign as Verified by and return to Procurement'}
              </button>
            </div> : receipt.signatureWorkflowStatus === 'Pending procurement'
              ? <p className="mx-auto max-w-[210mm] text-xs font-semibold text-black">Your Verified by signature was returned. Procurement will add the Received by signature next.</p>
              : <p className="mx-auto max-w-[210mm] text-xs font-semibold text-black">The Received by and Verified by signatures are complete.</p>}
          </div>;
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
