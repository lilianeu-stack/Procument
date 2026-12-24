import { useEffect, useState } from 'react';
import { Check, ClipboardList, RotateCw } from 'lucide-react';
import Modal from '../ui/Modal.jsx';
import ViewButton from '../ui/ViewButton.jsx';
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
  const [selectedReceiptId, setSelectedReceiptId] = useState(null);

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

  const selectedReceipt = receipts.find((receipt) => receipt.id === selectedReceiptId);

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
    {!selectedReceipt && <ErrorMessage>{error}</ErrorMessage>}
    {loading ? <p role="status" className="p-6 text-sm text-black">Loading Good Received Notes…</p>
      : receipts.length ? <div className="divide-y divide-subtle">
        {receipts.map((receipt) => {
          return <article key={receipt.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
            <div className="min-w-0">
              <h2 className="truncate text-sm font-bold">{receipt.reference}</h2>
              <p className="mt-1 text-xs text-black">
                {receipt.purchaseOrder || 'No purchase order'} · {receipt.supplier || receipt.suppliedBy || 'Supplier not recorded'}
              </p>
              <p className="mt-1 text-[11px] text-black">
                {receipt.grnDate ? dateLabel(receipt.grnDate) : 'Date not recorded'} · {signatureStatusLabel(receipt.signatureWorkflowStatus)}
              </p>
            </div>
            <ViewButton onClick={() => {
              setError('');
              setSelectedReceiptId(receipt.id);
            }} aria-label={`View Good Received Note ${receipt.reference}`} />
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
    {selectedReceipt && <Modal
      title={`Good Received Note · ${selectedReceipt.reference}`}
      size="xl"
      onClose={() => setSelectedReceiptId(null)}
    >
      <ErrorMessage>{error}</ErrorMessage>
      <article className="official-document business-document mx-auto max-w-[210mm]">
        <DocumentHeader meta={[selectedReceipt.reference, selectedReceipt.receivingDepartment, 'Goods receipt']} />
        <DocumentTitle>GOOD RECEIVED NOTE</DocumentTitle>

        <DocumentInfo>
          <DocumentField label="GRN reference" value={selectedReceipt.reference} />
          <DocumentField label="Status" value={signatureStatusLabel(selectedReceipt.signatureWorkflowStatus)} />
          <DocumentField label="Purchase order" value={selectedReceipt.purchaseOrder || '—'} />
          <DocumentField label="Supplier" value={selectedReceipt.supplier || selectedReceipt.suppliedBy || 'Supplier not recorded'} wide />
          <DocumentField label="Receiving Department" value={selectedReceipt.receivingDepartment || 'Department not recorded'} />
          <DocumentField label="GRN date" value={selectedReceipt.grnDate ? dateLabel(selectedReceipt.grnDate) : 'Date not recorded'} />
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
              {selectedReceipt.items.map((item, index) => <tr key={`${selectedReceipt.id}-${index}`}>
                <td className="official-strong">{item.itemName}</td>
                <td>{item.quantity}</td>
                <td>{item.unit || 'unit'}</td>
                <td>{item.comment || '—'}</td>
              </tr>)}
            </tbody>
          </table>
        </div>

        {selectedReceipt.receivedSignature || selectedReceipt.verifiedSignature ? <DocumentSection title="Recorded signatures">
          <div className="grid gap-3 sm:grid-cols-2">
            {selectedReceipt.receivedSignature && <div>
              <h3 className="official-label">Received by · {selectedReceipt.receivedByName || 'Name not recorded'}</h3>
              <img src={selectedReceipt.receivedSignature} alt="Received by signature" className="max-h-16 max-w-full object-contain" />
            </div>}
            {selectedReceipt.verifiedSignature && <div>
              <h3 className="official-label">Verified by · {selectedReceipt.verifiedByName || 'Name not recorded'}</h3>
              <img src={selectedReceipt.verifiedSignature} alt="Verified by signature" className="max-h-16 max-w-full object-contain" />
            </div>}
          </div>
        </DocumentSection> : null}

        {selectedReceipt.signatureWorkflowStatus === 'Pending supervisor' && <DocumentSection title="Verified by signature">
          <SignatureUpload label="Upload signature image" value={signatures[selectedReceipt.id] || null}
            onChange={(value) => setSignatures((current) => ({ ...current, [selectedReceipt.id]: value }))}
            disabled={busyId === selectedReceipt.id} />
        </DocumentSection>}
      </article>

      {selectedReceipt.signatureWorkflowStatus === 'Pending supervisor'
        ? <div className="mx-auto flex max-w-[210mm] justify-end border-t border-subtle pt-4">
          <button type="button" onClick={() => void returnReceipt(selectedReceipt)}
            disabled={!signatures[selectedReceipt.id] || busyId === selectedReceipt.id} className={buttonClass}>
            <Check size={14} aria-hidden="true" />
            {busyId === selectedReceipt.id ? 'Returning…' : 'Sign as Verified by and return to Procurement'}
          </button>
        </div>
        : selectedReceipt.signatureWorkflowStatus === 'Pending procurement'
          ? <p className="mx-auto max-w-[210mm] text-xs font-semibold text-black">Your Verified by signature was returned. Procurement will add the Received by signature next.</p>
          : <p className="mx-auto max-w-[210mm] text-xs font-semibold text-black">The Received by and Verified by signatures are complete.</p>}
    </Modal>}
  </PageCard>;
}
