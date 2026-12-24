import { useMemo, useState } from 'react';
import Modal from './Modal.jsx';
import { ErrorMessage, FormActions } from './PageCard.jsx';
import {
  DocumentField, DocumentHeader, DocumentInfo, DocumentTitle
} from '../documents/DocumentTemplate.jsx';
import { toDateInputValue } from '../../utils/dates.js';

const TODAY = toDateInputValue();

function supplierBlock(supplier) {
  return [supplier?.supplierName, supplier?.supplierContact, supplier?.supplierPhone,
    supplier?.supplierEmail, supplier?.supplierAddress].filter(Boolean).join(' · ');
}

export default function SupplierGRNForm({ supplier, order, onClose, onSubmit }) {
  const receivableLines = useMemo(() => (order?.lines || []).filter((line) =>
    line.deliveryStatus !== 'Rejected' && Number(line.outstandingQuantity) > 0
  ), [order]);

  const [form, setForm] = useState({
    grnDate: TODAY,
    lines: receivableLines.map((line) => ({
      purchaseOrderItemId: line.purchaseOrderItemId,
      quantity: String(line.outstandingQuantity),
      comment: ''
    }))
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  function updateLine(index, field, value) {
    setForm((current) => ({
      ...current,
      lines: current.lines.map((line, position) =>
        position === index ? { ...line, [field]: value } : line)
    }));
  }

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (!form.grnDate) throw new Error('Choose the GRN date.');
      if (form.grnDate < TODAY) throw new Error('The GRN date cannot be in the past.');
      const response = await onSubmit({
        purchaseOrderId: Number(order.id),
        source: `${supplier?.supplierName || 'Supplier'} · ${order.reference}`,
        suppliedBy: supplierBlock(supplier),
        grnDate: form.grnDate,
        lines: form.lines.map((line) => ({
          purchaseOrderItemId: Number(line.purchaseOrderItemId),
          quantity: Number(line.quantity),
          comment: line.comment
        }))
      });
      // Keep the note open with the delivery result. Closing immediately would
      // hide a failed supplier email and invite a duplicate GRN submission.
      setResult(response || { message: 'Good Received Note recorded.' });
    } catch (exception) {
      setError(exception.message);
    } finally {
      setBusy(false);
    }
  }

  return <Modal
    title={`Good Received Note · ${order.reference}`}
    size="xl"
    onClose={onClose}
  >
    <form onSubmit={submit} className="space-y-4">
      {result && <div role="status" className="rounded-xl border border-brand bg-hover px-4 py-3 text-xs leading-5 text-black">
        <p className="font-extrabold">{result.message}</p>
        <p className="mt-1">
          {result.signatureWorkflowStatus === 'Pending forwarding'
            ? 'The note is saved and must be forwarded to the Reviewer (Supervisor) for the Verified by signature.'
            : result.signatureWorkflowStatus === 'Pending supervisor'
              ? 'The note was forwarded to the Reviewer (Supervisor) for the Verified by signature.'
              : result.emailDelivery?.ok
            ? `Emailed to ${result.emailRecipient || supplier?.supplierEmail || 'the supplier'}.`
              : result.emailDelivery
                ? `The GRN was recorded, but the email was not delivered: ${result.emailDelivery?.error?.message || result.emailDelivery?.reason || 'unknown email error'}`
                : 'The Good Received Note was recorded.'}
        </p>
      </div>}
      <section className="official-document business-document">
        <DocumentHeader meta={[order.reference, order.departmentName, 'Goods receipt']} />
        <DocumentTitle>GOOD RECEIVED NOTE</DocumentTitle>

        <DocumentInfo>
          <DocumentField label="Receiving Department" value={order.departmentName || '—'} />
          <DocumentField label="Tel. No." value="—" />
          <DocumentField label="Supplied by" value={supplierBlock(supplier) || '—'} wide />
          <DocumentField label="Purchase order" value={order.reference} />
          <DocumentField label="GRN date" value={form.grnDate} />
        </DocumentInfo>

        {receivableLines.length ? <div className="overflow-x-auto rounded-lg border border-subtle">
          <table className="official-table">
            <colgroup>
              <col style={{ width: '12%' }} />
              <col style={{ width: '10%' }} />
              <col style={{ width: '48%' }} />
              <col style={{ width: '30%' }} />
            </colgroup>
            <thead>
              <tr>{['Quantity', 'Unit', 'Description item received', 'Comment'].map((cell) =>
                <th key={cell} className="font-extrabold">{cell}</th>)}</tr>
            </thead>
            <tbody>
              {receivableLines.map((line, index) => <tr key={line.purchaseOrderItemId}>
                <td className="align-top">
                  <input
                    aria-label={`Quantity for ${line.itemName}`}
                    required
                    min="1"
                    max={line.outstandingQuantity}
                    type="number"
                    value={form.lines[index]?.quantity ?? ''}
                    onChange={(event) => updateLine(index, 'quantity', event.target.value)}
                    className="field min-h-8 py-1"
                  />
                </td>
                <td className="align-top font-semibold">{line.unit || 'unit'}</td>
                <td className="align-top leading-6">
                  <span className="font-bold break-words">{line.itemName}</span>
                  {line.description && <span className="mt-1 block break-words text-[11px]">{line.description}</span>}
                  <span className="mt-1 block text-[10px]">
                    {line.quantity} ordered · {line.receivedQuantity} on previous GRNs
                  </span>
                </td>
                <td className="align-top">
                  <input
                    aria-label={`Comment for ${line.itemName}`}
                    value={form.lines[index]?.comment ?? ''}
                    onChange={(event) => updateLine(index, 'comment', event.target.value)}
                    className="field min-h-8 py-1"
                    placeholder="Optional comment"
                  />
                </td>
              </tr>)}
            </tbody>
          </table>
        </div> : <p role="status" className="rounded-lg border border-brand bg-hover px-3 py-4 text-center text-xs font-bold text-black">
          No available items from this supplier remain for a Good Received Note. Rejected items are never included.
        </p>}

        <div className="mt-5 border-t border-subtle pt-4">
          <div className="mb-4 flex justify-end">
            <label className="text-xs font-bold text-black">Date
              <input required type="date" min={TODAY} value={form.grnDate} onChange={(event) => {
                const value = event.target.value;
                if (value && value < TODAY) return;
                setForm({ ...form, grnDate: value });
              }} className="field mt-2" />
            </label>
          </div>
          <p className="rounded-lg border border-brand bg-hover px-3 py-3 text-xs leading-5 text-black">
            Creating the note forwards it to the assigned Reviewer (Supervisor) for the Verified by signature.
            Procurement adds the Received by signature after the Reviewer returns it.
          </p>
        </div>
      </section>

      <ErrorMessage>{error}</ErrorMessage>
      {result ? <div className="flex justify-end border-t border-subtle pt-4">
        <button type="button" onClick={onClose} className="rounded-lg bg-brand px-4 py-2 text-xs font-bold text-black transition-colors hover:bg-accent-tint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">
          Close
        </button>
      </div> : <FormActions
        busy={busy}
        disabled={!receivableLines.length}
        close={onClose}
        label="Create GRN"
        busyLabel="Creating…"
      />}
    </form>
  </Modal>;
}
