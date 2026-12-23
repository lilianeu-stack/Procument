import ViewButton from '../components/ui/ViewButton.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Mail, Plus, Send } from 'lucide-react';
import PageCard, { EmptyState, ErrorMessage, FormActions } from '../components/ui/PageCard.jsx';
import Modal from '../components/ui/Modal.jsx';
import DownloadButton from '../components/ui/DownloadButton.jsx';
import PrintButton from '../components/ui/PrintButton.jsx';
import PurchaseOrderDocument from '../components/documents/PurchaseOrderDocument.jsx';
import SupplierPricingAwardSummary from '../components/documents/SupplierPricingAwardSummary.jsx';
import SendForApprovalModal from '../components/portals/SendForApprovalModal.jsx';
import SupplierSelectionModal from '../components/portals/SupplierSelectionModal.jsx';
import StatusBadge from '../components/ui/StatusBadge.jsx';
import { dateLabel, dateTimeLabel } from '../utils/format.js';
import { toDateInputValue } from '../utils/dates.js';
import { requisitionDisplayReference } from '../utils/requisitionDisplay.js';
import { canAccessPermission, rolesForUser } from '../utils/access.js';
import {
  ATTACHMENT_ACCEPT, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS,
  filesToAttachments, formatFileSize, validateFiles
} from '../utils/attachments.js';
import {
  PURCHASE_ORDER_TYPES, calculatePurchaseTotals,
  configuredVatRate, formatRwf
} from '../utils/purchaseCalculations.js';

// The frontend values are previews only; the backend recalculates all totals.
// Overview cards open the existing page with a query filter. These groups mirror
// the dashboard counts without adding a new route or changing backend data.
// Status tabs above the table. Overview cards open the page with a query
// status, which selects the matching tab.
const PO_STATUS_TABS = [
  ['All', null],
  ['Pending approval', ['Pending approval']],
  ['Approved', ['Approved', 'Partially received']],
  ['Completed', ['Received']],
  ['Rejected', ['Rejected']]
];
const PO_STATUS_GROUPS = Object.fromEntries(PO_STATUS_TABS.filter(([, statuses]) => statuses));

const createPoButtonClass = 'inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-lg bg-reference px-4 py-2.5 text-xs font-semibold text-black transition-colors hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black focus-visible:ring-offset-2 sm:w-auto';
const rowActionClass = 'inline-flex min-h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-brand bg-white px-2.5 py-1.5 text-[10px] font-semibold text-black transition hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black focus-visible:ring-offset-1';
const rowPrimaryActionClass = 'inline-flex min-h-8 w-full items-center justify-center gap-1.5 rounded-lg bg-reference px-2.5 py-1.5 text-[10px] font-semibold text-black transition-colors hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black focus-visible:ring-offset-1';

const TODAY = toDateInputValue();
const MAX_PO_ATTACHMENT_TOTAL_BYTES = 7 * 1024 * 1024;

function normalizeDetail(response) {
  return response?.purchaseOrder || response?.order || response || {};
}

function DeliveryHandoffModal({ order, stockKeepers, busy, onClose, onSubmit, showSentLink }) {
  const [deliveryLocation, setDeliveryLocation] = useState('');
  const [deliveryDate, setDeliveryDate] = useState(dateInputValue(order.deliveryDate) || TODAY);
  const [assignedStockkeeperId, setAssignedStockkeeperId] = useState(String(stockKeepers[0]?.id || ''));
  const [message, setMessage] = useState('');
  const lines = order.items || order.lines || [];
  const [categories, setCategories] = useState(() => Object.fromEntries(lines.map((line) => [
    String(line.purchaseOrderItemId || line.id),
    line.category || ''
  ])));

  function submit(event) {
    event.preventDefault();
    void onSubmit({
      deliveryLocation,
      deliveryDate,
      assignedStockkeeperId: Number(assignedStockkeeperId),
      message,
      itemCategories: lines.map((line) => ({
        purchaseOrderItemId: Number(line.purchaseOrderItemId || line.id),
        category: categories[String(line.purchaseOrderItemId || line.id)] || ''
      }))
    });
  }

  return <Modal title={`Send purchase order to supplier · ${order.reference}`} size="xl" onClose={onClose}>
    <form onSubmit={submit} className="space-y-4 text-xs text-black">
      {showSentLink && <p role="status" className="rounded-lg border border-brand bg-white p-3 text-xs font-bold text-black">Purchase order handoff submitted.</p>}
      <p className="rounded-lg border border-subtle bg-white p-3">
        The signed Purchase Order and this delivery information will be sent to the assigned Stock Keeper for acknowledgement and physical receiving.
      </p>
      <div className="grid gap-2 rounded-lg border border-subtle bg-white p-3 sm:grid-cols-2">
        <p><strong>Supplier:</strong> {order.supplier || '—'}</p>
        <p><strong>Contact:</strong> {order.supplierContact || 'Not recorded'}</p>
        <p><strong>Email / phone:</strong> {order.supplierEmail || '—'}{order.supplierPhone ? ` · ${order.supplierPhone}` : ''}</p>
        <p><strong>Supplier address:</strong> {order.supplierAddress || 'Not recorded'}</p>
        <p><strong>Procurement officer:</strong> {order.createdByName || order.procurementOfficer || 'Current user'}</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block font-bold">Expected delivery date
          <input type="date" required value={deliveryDate} onChange={(event) => setDeliveryDate(event.target.value)} className="field mt-1" />
        </label>
        <label className="block font-bold">Delivery location / receiving store
          <input required maxLength={500} value={deliveryLocation} onChange={(event) => setDeliveryLocation(event.target.value)}
            className="field mt-1" placeholder="Store or delivery location" />
        </label>
        <label className="block font-bold sm:col-span-2">Assigned Stock Keeper
          <select required value={assignedStockkeeperId} onChange={(event) => setAssignedStockkeeperId(event.target.value)} className="field mt-1">
            <option value="">Select Stock Keeper</option>
            {stockKeepers.map((keeper) => <option key={keeper.id} value={keeper.id}>{keeper.name}</option>)}
          </select>
        </label>
        <label className="block font-bold sm:col-span-2">Procurement remarks
          <textarea maxLength={1000} value={message} onChange={(event) => setMessage(event.target.value)}
            className="field mt-1 min-h-20" placeholder="Optional delivery instructions or remarks" />
        </label>
      </div>
      <div className="rounded-lg border border-subtle bg-white p-3">
        <h3 className="mb-2 font-extrabold">Purchase order items</h3>
        {lines.length ? <div className="space-y-2">
          {lines.map((line) => {
            const id = String(line.purchaseOrderItemId || line.id);
            return <div key={id} className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_12rem] sm:items-center">
              <p><strong>{line.itemName || line.name}</strong> · {line.quantity} {line.unit || 'unit'}
                {line.description ? <span className="block text-[10px]">{line.description}</span> : null}
              </p>
              <label className="font-bold">Category
                <input maxLength={100} value={categories[id] || ''} onChange={(event) => setCategories({
                  ...categories, [id]: event.target.value
                })} className="field mt-1" placeholder="Enter item category" />
              </label>
            </div>;
          })}
        </div> : <p>The Purchase Order item list will be shown to the Stock Keeper.</p>}
      </div>
      {!stockKeepers.length && <p role="alert" className="rounded-lg border border-neutral-300 bg-white p-3">
        No active Stock Keeper is assigned to this department. The Purchase Order cannot be handed off.
      </p>}
      <div className="flex flex-wrap justify-end gap-2 border-t border-subtle pt-3">
        <button type="button" onClick={onClose} className="rounded-lg border border-brand bg-white px-4 py-2 font-bold text-black">{showSentLink ? 'Close' : 'Cancel'}</button>
        {!showSentLink && <button type="submit" disabled={busy || !stockKeepers.length} className="rounded-lg bg-reference px-4 py-2 font-bold text-black hover:brightness-95">
          {busy ? 'Sending…' : 'Send to supplier and Stock Keeper'}
        </button>}
      </div>
    </form>
  </Modal>;
}

// MySQL DATE values arrive as ISO timestamps, while <input type="date"> only
// accepts YYYY-MM-DD. Without this conversion the edit form silently clears
// the delivery date and blocks saving.
function dateInputValue(value) {
  if (!value) return '';
  const text = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : '';
}

function detailLines(order) {
  if (!Array.isArray(order?.items)) return [];
  return order.items.map((line) => ({
    id: line.id,
    itemName: line.itemName || line.name || '',
    description: line.description || '',
    quantity: String(line.quantity ?? 1),
    unit: line.unit || 'unit',
    unitPrice: String(line.unitPrice ?? '')
  }));
}

function supplierFor(rfq) {
  return {
    name: rfq?.selectedSupplier || rfq?.supplier || rfq?.awardedSupplier || '—',
    email: rfq?.selectedSupplierEmail || rfq?.awardedSupplierEmail || rfq?.supplierEmail || '—',
    phone: rfq?.selectedSupplierPhone || rfq?.awardedSupplierPhone || rfq?.supplierPhone || '—',
    address: rfq?.supplierAddress || rfq?.awardedSupplierAddress || rfq?.selectedSupplierAddress || '—'
  };
}

// A purchase order first goes to a Head of Department or Committee member for
// approval; only an approved order can be sent to the supplier.
function canSendForApproval(order) {
  return order?.status === 'Pending approval';
}

// Once an approval link is out, the action reads as a resend so Procurement
// knows the earlier link will be replaced rather than a first send.
function approvalSendLabel(order) {
  return order?.approval?.status === 'Pending' ? 'Resend for approval' : 'Send for approval';
}

// Only itemized lines submitted by the supplier can be placed on a purchase order.
function supplierQuoteLines(items) {
  return (Array.isArray(items) ? items : [])
    .filter((line) => String(line.itemName || '').trim())
    .map((line) => ({
      quotationItemId: line.quotationItemId,
      itemName: line.itemName || '',
      description: line.description || '',
      quantity: String(line.quantity ?? 1),
      unit: line.unit || 'unit',
      unitPrice: String(line.unitPrice ?? '')
    }));
}

function validateLines(lines) {
  if (!lines.length) return 'Add at least one purchase order line.';
  for (const [index, line] of lines.entries()) {
    if (!String(line.itemName || '').trim()) return `Line ${index + 1} needs a description.`;
    if (!Number.isInteger(Number(line.quantity)) || Number(line.quantity) < 1) return `Line ${index + 1} needs a whole quantity of at least 1.`;
    if (line.unitPrice === '' || !Number.isFinite(Number(line.unitPrice)) || Number(line.unitPrice) <= 0) return `Line ${index + 1} needs a valid supplier unit price.`;
  }
  return '';
}

function ItemTable({ lines }) {
  return <div className="space-y-3">
    <div className="overflow-x-auto rounded-lg border border-brand">
      <table className="w-full min-w-[760px] text-left text-xs">
        <thead className="bg-white text-[10px] uppercase text-black">
          <tr>{['Item No.', 'Quantity', 'Unit', 'Description'].map((heading) =>
            <th key={heading} className="whitespace-nowrap px-3 py-3 font-bold">{heading}</th>)}</tr>
        </thead>
        <tbody className="divide-y">
          {lines.map((line, index) => <tr key={line.id || `line-${index}`} className="align-top">
            <td className="px-3 py-3 font-bold text-black">{index + 1}</td>
            <td className="px-3 py-3">{line.quantity}</td>
            <td className="px-3 py-3">{line.unit}</td>
            <td className="min-w-[220px] px-3 py-3">
              <span className="font-bold">{line.itemName}</span>
              {line.description && <span className="mt-1 block text-black">{line.description}</span>}
            </td>
          </tr>)}
        </tbody>
      </table>
    </div>
  </div>;
}

export // "· Committee: 2 of 3 accepted" for a recommendation that went through the
// Procurement Committee.
function committeeTallyLabel(recommendation) {
  const total = Number(recommendation?.committeeTotal || 0);
  if (!total) return '';
  return ` · Committee: ${Number(recommendation.committeeAccepted || 0)} of ${total} accepted`;
}

export function OrderForm({
  rfqs, recommendations = [], initialRfqId, initialSupplierId,
  initialItems = [], onLoadQuotes, onClose, onSubmit, onSendIntent
}) {
  const awardedRfqs = rfqs.filter((rfq) => rfq.status === 'Awarded').map((rfq) => {
    const recommendation = recommendations.find((entry) =>
      Number(entry.rfqId) === Number(rfq.id) &&
      String(entry.recommendedSupplier) === String(rfq.selectedSupplier || rfq.supplier));
    return {
      ...rfq,
      __key: `rfq-${rfq.id}`,
      __supplierId: recommendation ? Number(recommendation.supplierId) : null,
      __recommendation: recommendation || null
    };
  });
  // Procurement's recommended supplier becomes selectable once at least half
  // of the committee members have accepted it; the RFQ is awarded by then.
  const recommendedRfqs = recommendations
    .filter((entry) => entry.readyForPurchaseOrder !== false)
    .filter((entry) => !awardedRfqs.some((rfq) =>
      Number(rfq.id) === Number(entry.rfqId) && Number(rfq.__supplierId) === Number(entry.supplierId)))
    .map((entry) => ({
      id: entry.rfqId,
      reference: entry.reference,
      status: 'Awarded',
      selectedSupplier: entry.recommendedSupplier,
      supplier: entry.recommendedSupplier,
      supplierContact: entry.supplierContact,
      supplierAddress: entry.supplierAddress,
      awardedAmount: Number(entry.quotationAmount) || 0,
      __key: `recommended-${entry.rfqId}-${entry.supplierId}`,
      __supplierId: Number(entry.supplierId),
      __recommendation: entry,
      supplierEmail: entry.supplierEmail,
      supplierPhone: entry.supplierPhone
    }));
  const selectableRfqs = [...awardedRfqs, ...recommendedRfqs];
  const initialKey = selectableRfqs.find((rfq) =>
    Number(rfq.id) === Number(initialRfqId) &&
    (!initialSupplierId || Number(rfq.__supplierId) === Number(initialSupplierId)))?.__key || '';
  const initialItemsKey = JSON.stringify(initialItems || []);
  const initialSupplierLines = useMemo(() => supplierQuoteLines(initialItems), [initialItemsKey]);
  const [form, setForm] = useState({
    selection: initialKey,
    deliveryDate: '',
    type: 'Standard'
  });
  const [lines, setLines] = useState(initialSupplierLines);
  const [error, setError] = useState('');
  const [selectedAttachments, setSelectedAttachments] = useState([]);
  const [attachmentError, setAttachmentError] = useState('');
  const [busy, setBusy] = useState(false);

  const selectedRfq = selectableRfqs.find((rfq) => rfq.__key === form.selection);
  const selectedKey = selectedRfq?.__key || '';
  const supplier = supplierFor(selectedRfq);

  useEffect(() => {
    let active = true;
    async function applySupplierLines() {
      if (!selectedRfq) {
        if (active) setLines([]);
        return;
      }
      if (active) setError('');
      // The recommendation card already carries the exact lines the supplier submitted.
      const passedLines = selectedKey === initialKey ? initialSupplierLines : [];
      if (passedLines.length) {
        if (active) setLines(passedLines);
        return;
      }
      const recommendation = recommendations.find((entry) =>
        Number(entry.rfqId) === Number(selectedRfq.id) &&
        (!selectedRfq.__supplierId || Number(entry.supplierId) === Number(selectedRfq.__supplierId)));
      const recommendedLines = supplierQuoteLines(recommendation?.items);
      if (recommendedLines.length) {
        if (active) setLines(recommendedLines);
        return;
      }
      if (onLoadQuotes && selectedRfq.id) {
        try {
          const detail = await onLoadQuotes(selectedRfq.id);
          const quotes = Array.isArray(detail?.quotations) ? detail.quotations : [];
          const quote = selectedRfq.__supplierId
            ? quotes.find((entry) => Number(entry.supplierId) === Number(selectedRfq.__supplierId))
            : quotes.find((entry) => entry.selected) || quotes[0];
          const quotedLines = supplierQuoteLines(quote?.items);
          if (!active) return;
          if (quotedLines.length) {
            setLines(quotedLines);
            return;
          }
        } catch {
          if (active) {
            setLines([]);
            setError('The selected supplier quotation could not be loaded. Please try again.');
          }
          return;
        }
      }
      if (!active) return;
      setLines([]);
      setError('The selected supplier quotation has no itemized prices. A purchase order cannot be created until the supplier submits prices for every requested item.');
    }
    void applySupplierLines();
    return () => { active = false; };
  }, [selectedKey, initialKey, initialItemsKey, recommendations, onLoadQuotes]);

  function addAttachments(event) {
    const chosen = Array.from(event.currentTarget.files || []);
    event.currentTarget.value = '';
    if (!chosen.length) return;
    const result = validateFiles(chosen, selectedAttachments.length);
    if (!result.files.length) {
      setAttachmentError(result.error);
      return;
    }
    const next = [...selectedAttachments, ...result.files];
    if (next.reduce((total, file) => total + file.size, 0) > MAX_PO_ATTACHMENT_TOTAL_BYTES) {
      setAttachmentError('Supporting documents must total no more than 7 MB.');
      return;
    }
    setSelectedAttachments(next);
    setAttachmentError(result.error);
  }

  function reviewAttachment(file) {
    const url = URL.createObjectURL(file);
    const preview = window.open(url, '_blank');
    if (!preview) {
      URL.revokeObjectURL(url);
      setAttachmentError('Allow pop-ups to review the selected document.');
      return;
    }
    preview.opener = null;
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  async function formPayload() {
    // The backend derives lines, VAT and totals from the quotation. When the
    // entry came from Procurement's recommendation, send that supplier so the
    // backend awards the matching quotation before saving the PO.
    return {
      rfqId: Number(selectedRfq?.id),
      ...(selectedRfq?.__supplierId ? { supplierId: Number(selectedRfq.__supplierId) } : {}),
      deliveryDate: form.deliveryDate,
      type: form.type,
      attachments: await filesToAttachments(selectedAttachments)
    };
  }

  function validationProblem() {
    if (!form.selection) return 'Choose an awarded RFQ or Procurement recommendation.';
    if (!form.deliveryDate) return 'Choose the expected delivery date.';
    if (form.deliveryDate < TODAY) return 'The delivery date cannot be in the past.';
    if (!lines.length) return 'The selected supplier quotation must include itemized prices for every requested item.';
    return validateLines(lines);
  }

  async function startSend() {
    const problem = validationProblem();
    if (problem) { setError(problem); return; }
    setError('');
    setBusy(true);
    try {
      if (!onSendIntent) throw new Error('Sending the official purchase order is not available.');
      const payload = await formPayload();
      await onSendIntent({
        id: null,
        reference: 'New purchase order',
        supplier: supplier.name,
        type: form.type,
        total: calculatePurchaseTotals(lines, configuredVatRate()).total,
        deliveryDate: form.deliveryDate,
        __createPayload: payload
      });
    } catch (exception) {
      setError(exception.message || 'The Purchase Order could not be saved.');
    } finally { setBusy(false); }
  }

  return <Modal title="New purchase order · official form" size="xl" onClose={onClose}>
    <form onSubmit={(event) => { event.preventDefault(); void startSend(); }} className="space-y-5">
      <section>
        <h3 className="mb-3 text-xs font-extrabold uppercase tracking-wide text-black">Purchase order details</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-xs font-bold">Awarded RFQ / Procurement recommendation *
            <select required value={form.selection} onChange={(event) => setForm({ ...form, selection: event.target.value })} className="field">
              <option value="">Choose an RFQ or recommendation…</option>
              {awardedRfqs.length > 0 && <optgroup label="Awarded RFQs">
                {awardedRfqs.map((rfq) => <option key={rfq.__key} value={rfq.__key}>{rfq.reference} · {rfq.selectedSupplier}{committeeTallyLabel(rfq.__recommendation)}</option>)}
              </optgroup>}
              {recommendedRfqs.length > 0 && <optgroup label="Procurement recommendations">
                {recommendedRfqs.map((rfq) => <option key={rfq.__key} value={rfq.__key}>{rfq.reference} · Recommended: {rfq.selectedSupplier}{committeeTallyLabel(rfq.__recommendation)}</option>)}
              </optgroup>}
            </select>
          </label>
          <label className="block text-xs font-bold">Type
            <select value={form.type} onChange={(event) => setForm({ ...form, type: event.target.value })} className="field">
              {PURCHASE_ORDER_TYPES.map((type) => <option key={type}>{type}</option>)}
            </select>
          </label>
          <label className="block text-xs font-bold">P.O No
            <input readOnly value="Assigned when saved" className="field bg-white text-black" />
          </label>
          <label className="block text-xs font-bold">Date
            <input readOnly value={dateLabel(new Date().toISOString())} className="field bg-white text-black" />
          </label>
          <label className="block text-xs font-bold">Date of Delivery *
            <input required type="date" min={TODAY} value={form.deliveryDate} onChange={(event) => {
              const value = event.target.value;
              if (value && value < TODAY) return;
              setForm({ ...form, deliveryDate: value });
            }} className="field" />
          </label>
        </div>
      </section>

      <section className="rounded-lg border border-brand bg-white p-4">
        <h3 className="mb-3 text-xs font-extrabold uppercase tracking-wide text-black">Registered supplier information</h3>
        <dl className="grid gap-3 text-xs sm:grid-cols-4">
          <div><dt className="text-[10px] text-black">Supplier</dt><dd className="font-bold">{supplier.name}</dd></div>
          <div><dt className="text-[10px] text-black">Supplier Email</dt><dd className="break-all font-bold">{supplier.email}</dd></div>
          <div><dt className="text-[10px] text-black">Supplier Phone</dt><dd className="font-bold">{supplier.phone}</dd></div>
          <div><dt className="text-[10px] text-black">Address</dt><dd className="font-bold">{supplier.address}</dd></div>
        </dl>
        <p className="mt-2 text-[10px] text-black">Registered details come from the awarded or Procurement-recommended supplier quotation and are printed on the official purchase order.</p>
      </section>

        <section className="space-y-3 rounded-lg border border-brand bg-white p-4">
          <div>
            <h3 className="text-xs font-extrabold uppercase tracking-wide text-black">Supplier attachments <span className="font-semibold normal-case">(optional)</span></h3>
            <p className="mt-1 text-[10px] text-black">Selected supporting documents will be emailed to the Supplier with the approved Purchase Order. You can review or remove them before saving.</p>
          </div>
          <label className="block text-xs font-bold">Add documents
            <input type="file" multiple accept={ATTACHMENT_ACCEPT} onChange={addAttachments}
              className="field mt-1 w-full bg-white" />
          </label>
          <p className="text-[10px] text-black/70">Up to {MAX_ATTACHMENTS} files, {formatFileSize(MAX_ATTACHMENT_BYTES)} each and 7 MB total.</p>
          {selectedAttachments.length > 0
            ? <ul className="space-y-2" aria-label="Selected supplier attachments">
              {selectedAttachments.map((file, index) => <li key={`${file.name}-${file.lastModified}-${index}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-subtle px-3 py-2">
                <span className="min-w-0">
                  <span className="block break-all text-xs font-semibold">{file.name}</span>
                  <span className="text-[10px] text-black">{formatFileSize(file.size)}</span>
                </span>
                <span className="flex gap-2">
                  <button type="button" disabled={busy} onClick={() => reviewAttachment(file)}
                    className="rounded-lg border border-brand px-3 py-1.5 text-[10px] font-bold">Review</button>
                  <button type="button" disabled={busy} onClick={() => {
                    setSelectedAttachments((current) => current.filter((_, selectedIndex) => selectedIndex !== index));
                    setAttachmentError('');
                  }} className="rounded-lg border border-brand px-3 py-1.5 text-[10px] font-bold">Remove</button>
                </span>
              </li>)}
            </ul>
            : <p className="text-xs text-black">No supporting documents selected.</p>}
          {attachmentError && <p role="alert" className="text-xs font-semibold text-danger">{attachmentError}</p>}
        </section>

      <p className="text-[10px] text-black">The Prepared by line of the official purchase order carries the signature saved on your Profile page.</p>

      <section>
        <h3 className="mb-3 text-xs font-extrabold uppercase tracking-wide text-black">Purchase order items</h3>
        {lines.length ? <ItemTable lines={lines} /> : <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-black">No itemized supplier prices are available for this RFQ.</p>}
        <p className="mt-2 text-[10px] text-black">Item descriptions, quantities and prices are read-only and come directly from the selected supplier quotation.</p>
      </section>

      <ErrorMessage>{error}</ErrorMessage>
      <div className="flex flex-wrap justify-end gap-2 border-t border-subtle pt-4">
        <button type="button" onClick={onClose} className="rounded-lg border border-brand px-4 py-2 text-xs font-bold">Cancel</button>
        <button type="submit" disabled={busy}
          className="inline-flex items-center gap-2 rounded-lg bg-brand px-4 py-2 text-xs font-bold text-black disabled:opacity-60">
          <Send size={14} />{busy ? 'Saving & Sending PO…' : 'Save & Send PO'}
        </button>
      </div>
    </form>
  </Modal>;
}

export function OrderEditForm({ order, onClose, onSubmit, onSendIntent }) {
  const [form, setForm] = useState({
    type: order.type || 'Standard',
    deliveryDate: dateInputValue(order.deliveryDate),
    supplierContact: order.supplierContact || '',
    supplierAddress: order.supplierAddress || ''
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  function formPayload() {
    // Totals are deliberately not sent: the backend recalculates them.
    return {
      type: form.type,
      deliveryDate: form.deliveryDate,
      supplierContact: form.supplierContact,
      supplierAddress: form.supplierAddress
    };
  }

  async function startSend() {
    if (!form.deliveryDate) { setError('Choose the delivery date.'); return; }
    if (form.deliveryDate < TODAY) { setError('The delivery date cannot be in the past.'); return; }
    setError('');
    setBusy(true);
    try {
      if (!onSendIntent) throw new Error('Sending the official purchase order is not available.');
      await onSendIntent({
        ...order,
        __updatePayload: formPayload()
      });
    } catch (exception) {
      setError(exception.message || 'The Purchase Order could not be saved.');
    } finally { setBusy(false); }
  }

  return <Modal title={`Edit purchase order · ${order.reference}`} size="xl" onClose={onClose}>
    <form onSubmit={(event) => { event.preventDefault(); void startSend(); }} className="space-y-5">
      <section>
        <h3 className="mb-3 text-xs font-extrabold uppercase tracking-wide text-black">Purchase order details</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-xs font-bold">Supplier
            <input readOnly value={order.supplier || '—'} className="field bg-white text-black" />
          </label>
          <label className="block text-xs font-bold">P.O No
            <input readOnly value={order.reference || '—'} className="field bg-white text-black" />
          </label>
          <label className="block text-xs font-bold">Supplier Contact
            <input value={form.supplierContact} onChange={(event) => setForm({ ...form, supplierContact: event.target.value })} className="field" />
          </label>
          <label className="block text-xs font-bold">Type
            <select value={form.type} onChange={(event) => setForm({ ...form, type: event.target.value })} className="field">
              {[...new Set([form.type, ...PURCHASE_ORDER_TYPES])].map((type) => <option key={type}>{type}</option>)}
            </select>
          </label>
          <label className="block text-xs font-bold sm:col-span-2">Address
            <input value={form.supplierAddress} onChange={(event) => setForm({ ...form, supplierAddress: event.target.value })} className="field" />
          </label>
          <label className="block text-xs font-bold">Date
            <input readOnly value={dateLabel(order.createdAt || order.date)} className="field bg-white text-black" />
          </label>
          <label className="block text-xs font-bold">Date of Delivery *
            <input required type="date" min={TODAY} value={form.deliveryDate} onChange={(event) => {
              const value = event.target.value;
              if (value && value < TODAY) return;
              setForm({ ...form, deliveryDate: value });
            }} className="field" />
          </label>
        </div>
        <p className="mt-2 text-[10px] text-black">VAT is fixed at {configuredVatRate()}% by the configured business settings and cannot be edited here.</p>
      </section>

      <section>
        <h3 className="mb-3 text-xs font-extrabold uppercase tracking-wide text-black">Purchase order items</h3>
        <ItemTable lines={detailLines(order)} />
        <p className="mt-2 text-[10px] text-black">Supplier quotation items and prices cannot be changed after they are added to the purchase order.</p>
      </section>

      <ErrorMessage>{error}</ErrorMessage>
      <div className="flex flex-wrap justify-end gap-2 border-t border-subtle pt-4">
        <button type="button" onClick={onClose} className="rounded-lg border border-brand px-4 py-2 text-xs font-bold">Cancel</button>
        <button type="submit" disabled={busy}
          className="inline-flex items-center gap-2 rounded-lg bg-brand px-4 py-2 text-xs font-bold text-black disabled:opacity-60">
          <Send size={14} />{busy ? 'Saving & Sending PO…' : 'Save & Send PO'}
        </button>
      </div>
    </form>
  </Modal>;
}

function ReceiptForm({ order, items, onClose, onSubmit }) {
  const [form, setForm] = useState({ itemId: '', quantity: '1', source: order.reference, isFinal: false });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event) {
    event.preventDefault(); setBusy(true); setError('');
    try { await onSubmit({ ...form, itemId: Number(form.itemId), quantity: Number(form.quantity), purchaseOrderId: order.id }); onClose(); }
    catch (exception) { setError(exception.message); }
    finally { setBusy(false); }
  }
  return <Modal title={`Receive goods · ${order.reference}`} onClose={onClose}><form onSubmit={submit} className="space-y-4">
    <label className="block text-xs font-bold">Inventory item<select required value={form.itemId} onChange={(event) => setForm({ ...form, itemId: event.target.value })} className="field"><option value="">Choose an item…</option>{items.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.sku}</option>)}</select></label>
    <label className="block text-xs font-bold">Quantity received<input required min="1" type="number" value={form.quantity} onChange={(event) => setForm({ ...form, quantity: event.target.value })} className="field" /></label>
    <label className="block text-xs font-bold">Delivery/source reference<input required value={form.source} onChange={(event) => setForm({ ...form, source: event.target.value })} className="field" /></label>
    <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={form.isFinal} onChange={(event) => setForm({ ...form, isFinal: event.target.checked })} />This is the final delivery</label>
    <ErrorMessage>{error}</ErrorMessage><FormActions busy={busy} close={onClose} label="Record GRN" />
  </form></Modal>;
}

export default function PurchaseOrdersPage({
  orders = [], rfqs = [], items = [], suppliers = [], user = {}, requisition = null,
  query = {}, navigate, onCreate, onDecision, onReceive, getPurchaseOrder, updatePurchaseOrder,
  loadApprovers, onLoadCommitteeRecommendations, onLoadQuotes, onSendForApproval, onRevokeApproval,
  sendPurchaseOrderToSupplier, sendPurchaseOrderToSuppliers, getPurchaseOrderStockKeepers, onSaveSignatures
}) {
  const [creating, setCreating] = useState(false);
  const [poSelection, setPoSelection] = useState(null);
  const [recommendations, setRecommendations] = useState([]);
  const [statusTab, setStatusTab] = useState(
    Object.prototype.hasOwnProperty.call(PO_STATUS_GROUPS, query.status) ? query.status : 'All'
  );
  const [receiving, setReceiving] = useState(null);
  const [sendOrder, setSendOrder] = useState(null);
  const [deliveryOrder, setDeliveryOrder] = useState(null);
  const [deliveryStockkeepers, setDeliveryStockkeepers] = useState([]);
  const [sendBusy, setSendBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [detail, setDetail] = useState(null);
  const [pricingOrder, setPricingOrder] = useState(null);
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkResult, setLinkResult] = useState(null);
  const [showSentLink, setShowSentLink] = useState(false);
  const [detailMode, setDetailMode] = useState('');
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [recommendationError, setRecommendationError] = useState('');
  const openedQueryOrder = useRef(null);
  const openedQueryRfq = useRef(null);
  const assignedRoles = rolesForUser(user);
  const canCreate = canAccessPermission(user, 'manage', 'PurchaseOrder');
  const canApprove = canAccessPermission(user, 'approve', 'PurchaseOrderApproval');
  const canReceive = assignedRoles.some((role) => ['admin', 'storekeeper', 'procurement'].includes(role))
    && canAccessPermission(user, 'manage', 'PurchaseOrder');

  const requestId = requisition ? Number(requisition.id ?? requisition) : null;
  const scopedOrders = requestId
    ? orders.filter((order) => Number(order.requisitionId) === requestId)
    : orders;
  const activePoStatuses = PO_STATUS_GROUPS[statusTab] || null;
  const countForTab = (statuses) => (statuses
    ? scopedOrders.filter((order) => statuses.includes(order.status)).length
    : scopedOrders.length);
  // Pending orders first, then the newest reference, so work waiting for a
  // decision is always at the top of the table.
  const visibleOrders = (activePoStatuses
    ? scopedOrders.filter((order) => activePoStatuses.includes(order.status))
    : scopedOrders
  ).slice().sort((first, second) => {
    const pending = (order) => (order.status === 'Pending approval' ? 0 : 1);
    return pending(first) - pending(second) || String(second.reference).localeCompare(String(first.reference));
  });
  const scopedRfqs = requestId
    ? rfqs.filter((rfq) => Number(rfq.requisitionId) === requestId)
    : rfqs;
  const awardedRfqs = scopedRfqs.filter((rfq) => rfq.status === 'Awarded');
  const visibleRecommendations = useMemo(() => {
    const unique = new Map();
    for (const entry of recommendations) {
      if (requestId && Number(entry.requisitionId) !== requestId) continue;
      const key = `${entry.rfqId}:${entry.supplierId}`;
      if (!unique.has(key)) unique.set(key, entry);
    }
    return [...unique.values()];
  }, [recommendations, requestId]);
  const linkedRfqId = Number(query.rfq || 0);
  const linkedRecommendation = visibleRecommendations.find((entry) => Number(entry.rfqId) === linkedRfqId);
  const queryHasAwardedRfq = awardedRfqs.some((rfq) => Number(rfq.id) === linkedRfqId);
  const initialRfqId = poSelection?.rfqId || (requestId && awardedRfqs.length === 1
    ? awardedRfqs[0].id
    : queryHasAwardedRfq ? linkedRfqId : linkedRecommendation?.rfqId || '');
  const initialSupplierId = poSelection?.supplierId || (!queryHasAwardedRfq ? linkedRecommendation?.supplierId : null) || null;

  async function refreshRecommendations() {
    if (typeof onLoadCommitteeRecommendations !== 'function') return;
    try {
      const response = await onLoadCommitteeRecommendations();
      setRecommendations(Array.isArray(response?.recommendations) ? response.recommendations : []);
      setRecommendationError('');
    } catch (exception) {
      setRecommendationError(exception.message || 'Recommended suppliers could not be loaded.');
    }
  }

  useEffect(() => {
    void refreshRecommendations();
    // Load once when the Purchase orders workspace opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!Number.isInteger(linkedRfqId) || linkedRfqId <= 0 || !initialRfqId) return;
    if (openedQueryRfq.current === linkedRfqId) return;
    openedQueryRfq.current = linkedRfqId;
    setCreating(true);
  }, [linkedRfqId, initialRfqId]);

  async function decide(id, decision) {
    try { await onDecision(id, decision); setError(''); }
    catch (exception) { setError(exception.message); }
  }

  async function openDetail(order, mode = 'view') {
    setDetail(null); setDetailMode(mode); setDetailError(''); setDetailLoading(true);
    try {
      const response = getPurchaseOrder ? await getPurchaseOrder(order.id) : order;
      const full = normalizeDetail(response);
      setDetail({
        ...order,
        ...full,
        supplier: full.supplier || order.supplier,
        reference: full.reference || order.reference
      });
    } catch (exception) {
      setDetailError(exception.message || 'The purchase order could not be opened.');
    } finally { setDetailLoading(false); }
  }

  function closeDetail() {
    setDetail(null); setDetailMode(''); setDetailError('');
    setLinkResult(null);
  }

  // Overview links carry `order`; opening the existing Purchase orders page with
  // that parameter reveals the actual official document instead of a filtered list.
  const linkedOrderId = Number(query.order || query.view || 0);
  useEffect(() => {
    if (!Number.isInteger(linkedOrderId) || linkedOrderId <= 0) return;
    if (openedQueryOrder.current === linkedOrderId) return;
    const linkedOrder = scopedOrders.find((order) => Number(order.id) === linkedOrderId);
    if (!linkedOrder) return;
    openedQueryOrder.current = linkedOrderId;
    void openDetail(linkedOrder, 'view');
  }, [linkedOrderId, scopedOrders, getPurchaseOrder]);

  async function saveEdit(payload) {
    if (!updatePurchaseOrder || !detail) throw new Error('Purchase order editing is not available.');
    const result = await updatePurchaseOrder(detail.id, payload);
    const refreshed = normalizeDetail(result);
    setDetail({ ...detail, ...refreshed });
    setDetailMode('view');
    return refreshed;
  }


  async function prepareSupplierRequest(preview) {
    let saved;
    if (preview.__createPayload) {
      if (!onCreate) throw new Error('Purchase Order creation is not available.');
      saved = await onCreate(preview.__createPayload);
      setCreating(false);
      setPoSelection(null);
      await refreshRecommendations();
    } else if (preview.__updatePayload) {
      if (!updatePurchaseOrder) throw new Error('Purchase Order editing is not available.');
      saved = normalizeDetail(await updatePurchaseOrder(preview.id, preview.__updatePayload));
      closeDetail();
    } else {
      throw new Error('Save the Purchase Order before sending it to the supplier.');
    }

    const id = saved?.id ?? saved?.purchaseOrder?.id ?? preview.id;
    const reference = saved?.reference || saved?.purchaseOrder?.reference || preview.reference;
    if (!id || !reference || reference === 'New purchase order') {
      throw new Error('The saved Purchase Order reference could not be confirmed.');
    }
    await sendOfficialPurchaseOrder({ id, reference });
  }

  async function refreshDetail(id) {
    if (!getPurchaseOrder) return;
    try {
      const response = await getPurchaseOrder(id);
      const refreshed = normalizeDetail(response);
      setDetail((current) => current && Number(current.id) === Number(id)
        ? { ...current, ...refreshed }
        : current);
    } catch { /* the list refresh already reports broader API failures */ }
  }

  // The supplier receives the saved official purchase order PDF itself, never
  // the RFQ or the supplier-pricing form. The backend attaches the same signed
  // document produced by Download official PDF.
  async function sendOfficialPurchaseOrder(order, payload = {}) {
    if (!sendPurchaseOrderToSupplier) throw new Error('Sending the official purchase order is not available.');
    const id = Number(order?.id);
    if (!Number.isInteger(id) || id < 1) {
      throw new Error('Save the Purchase Order before sending it to the supplier.');
    }
    setSendBusy(true); setError(''); setNotice('');
    try {
      const response = await sendPurchaseOrderToSupplier(id, payload);
      const accepted = Number(response?.emailDelivery?.accepted) || 0;
      const failed = Number(response?.emailDelivery?.failed) || 0;
      setNotice(failed && !accepted
        ? `${response.deliveryQueued ? 'Items were queued for Storekeeper review, but ' : ''}the official purchase order was not delivered. Check the email delivery status and try again.`
        : response.message || `Official purchase order ${order?.reference || ''} sent to the registered supplier.`);
      await refreshDetail(id);
      return response;
    } finally { setSendBusy(false); }
  }

  async function generateSupplierLink(order) {
    if (!sendPurchaseOrderToSuppliers) throw new Error('Generating supplier links is not available.');
    const id = order?.id;
    if (!Number.isInteger(Number(id)) || Number(id) < 1) throw new Error('Save the Purchase Order before generating a supplier link.');
    const supplierId = Number(order?.supplierId);
    if (!Number.isInteger(supplierId) || supplierId < 1) throw new Error('This purchase order has no supplier to generate a link for.');
    setLinkBusy(true);
    setError('');
    try {
      const response = await sendPurchaseOrderToSuppliers(Number(id), { supplierIds: [supplierId], forceRegenerate: true });
      const delivery = Array.isArray(response?.deliveries) ? response.deliveries[0] : null;
      const link = delivery?.responseLink || '';
      if (!link) throw new Error(response?.message || 'The supplier link was created but no link was returned.');
      setLinkResult({
        orderId: Number(id),
        supplierName: delivery?.supplierName || order?.supplier || 'Supplier',
        link,
        message: response?.message || 'Supplier link generated.'
      });
      setNotice('Supplier link generated. Copy and share it with the supplier.');
    } catch (exception) {
      setError(exception.message || 'Could not generate the supplier link.');
    } finally {
      setLinkBusy(false);
    }
  }

  async function emailPurchaseOrder(order) {
    const id = Number(order?.id);
    if (!Number.isInteger(id) || id < 1) return setError('Save the Purchase Order before sending it to the supplier.');
    setSendBusy(true); setError(''); setNotice('');
    try {
      const [purchaseOrderResult, keeperResult] = await Promise.all([
        getPurchaseOrder ? getPurchaseOrder(id) : Promise.resolve(order),
        getPurchaseOrderStockKeepers ? getPurchaseOrderStockKeepers(id) : Promise.resolve({ stockkeepers: [] })
      ]);
      setDeliveryStockkeepers(keeperResult.stockkeepers || []);
      setShowSentLink(false); setLinkResult(null);
      setDeliveryOrder(normalizeDetail(purchaseOrderResult));
    } catch (exception) {
      setError(exception.message || 'Purchase order delivery information could not be loaded.');
    } finally { setSendBusy(false); }
  }

  async function submitDeliveryHandoff(payload) {
    try {
      await sendOfficialPurchaseOrder(deliveryOrder, payload);
    } catch (exception) {
      setError(exception.message || 'The purchase order could not be sent.');
    }

    setShowSentLink(true);
  }

  async function saveAndSend(order, payload) {
    if (!onSendForApproval) throw new Error('Sending purchase orders is not available.');
    const id = Number(order.id);
    if (!Number.isInteger(id) || id < 1 || order.__createPayload || order.__updatePayload) {
      throw new Error('Save the Purchase Order before confirming approval.');
    }
    const response = await onSendForApproval(id, payload);
    setNotice(response.message || 'Purchase order sent for approval.');
    setError('');
    return response;
  }

  function closeSendModal() {
    const sentId = sendOrder?.id;
    setSendOrder(null);
    if (sentId) {
      if (detailMode === 'edit') setDetailMode('view');
      void refreshDetail(sentId);
    }
  }

  async function revokeApproval(order) {
    try {
      await onRevokeApproval(order.id, order.approval.id);
      setNotice('Approval link revoked. The purchase order remains pending approval.');
      setError('');
      await refreshDetail(order.id);
    } catch (exception) {
      setError(exception.message || 'The approval link could not be revoked.');
    }
  }

  return <>
    <PageCard className="shadow-dashboard" title="Purchase orders" description={`${visibleOrders.length} orders${requisition ? ` · ${requisitionDisplayReference(requisition)}` : ''} · Official forms, approval and delivery tracking`} action={canCreate && <button type="button" onClick={() => { setPoSelection(null); setCreating(true); }} className={createPoButtonClass}><Plus size={15} />Create PO</button>}>
      {error && <div className="p-4"><ErrorMessage>{error}</ErrorMessage></div>}
      {detailError && <div className="p-4"><ErrorMessage>{detailError}</ErrorMessage></div>}
      {recommendationError && <div className="px-4 pb-3"><ErrorMessage>{recommendationError}</ErrorMessage></div>}
      {notice && <div className="px-4 pb-4"><p role="status" className="rounded-lg bg-white px-3 py-2 text-xs font-semibold text-black">{notice}</p></div>}
      <div className="flex flex-wrap items-center gap-3 border-b border-subtle px-4 pb-3">
        <label className="block text-xs font-bold">
          Status
          <select value={statusTab} onChange={(event) => setStatusTab(event.target.value)}
            aria-label="Purchase order status" className="field mt-1 w-56">
            {PO_STATUS_TABS.map(([label, statuses]) => <option key={label} value={label}>
              {label} ({countForTab(statuses)})
            </option>)}
          </select>
        </label>
        <span className="text-xs text-black">{visibleOrders.length} shown</span>
      </div>

      {visibleOrders.length ? <div className="overflow-x-auto">
        <table className="w-full min-w-[1120px] table-fixed border-collapse text-left text-xs">
          <colgroup>
            <col style={{ width: '10%' }} />
            <col style={{ width: '18%' }} />
            <col style={{ width: '11%' }} />
            <col style={{ width: '22%' }} />
            <col style={{ width: '10%' }} />
            <col style={{ width: '14%' }} />
            <col style={{ width: '15%' }} />
          </colgroup>
          <thead className="bg-hover text-[10px] uppercase tracking-[.08em] text-black">
            <tr className="border-b border-subtle">
              {['PO', 'Supplier / registered contact', 'Requisition', 'Items', 'Delivery', 'Status', 'Actions']
                .map((cell) => <th key={cell} scope="col" className="whitespace-nowrap px-3 py-3.5 font-extrabold">{cell}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-subtle">
            {visibleOrders.map((order) => <tr key={order.id} className="align-top transition-colors hover:bg-hover">
              <td className="break-words px-3 py-4 font-extrabold leading-5 text-black">{order.reference}</td>
              <td className="px-3 py-4">
                <div className="break-words font-bold leading-5 text-black">{order.supplier || '—'}</div>
                <div className="mt-1 break-words text-[10px] leading-4 text-black">
                  {order.supplierContact || 'No contact recorded'}{order.supplierAddress ? ` · ${order.supplierAddress}` : ''}
                </div>
              </td>
              <td className="break-words px-3 py-4 font-medium text-black">{order.requisitionDisplayReference || '—'}</td>
              <td className="whitespace-pre-line break-words px-3 py-4 text-[11px] leading-5 text-black">{order.items || '—'}</td>
              <td className="whitespace-nowrap px-3 py-4 tabular-nums text-black">{dateLabel(order.deliveryDate) || '—'}</td>
              <td className="px-3 py-4">
                <StatusBadge value={order.status} className="max-w-full whitespace-normal text-[10px] leading-tight" />
                {order.supplierPricingStatus && order.supplierPricingStatus !== 'Not requested'
                  && <div className="mt-1.5 break-words text-[10px] leading-4 text-black">Supplier pricing · {order.supplierPricingStatus}</div>}
                {order.approval && <div className="mt-1.5 break-words text-[10px] leading-4 text-black">
                  {order.approval.status === 'Pending' ? `Sent to ${order.approval.recipientName}` : `Approval ${order.approval.status}`}
                  {order.approval.decisionComment ? ` · “${order.approval.decisionComment}”` : ''}
                </div>}
              </td>
              <td className="px-3 py-4">
                <div className="flex flex-col gap-1.5">
                  <ViewButton onClick={() => openDetail(order, 'view')}
                    aria-label={`View purchase order ${order.reference}`} className="w-full" />
                  {canCreate && order.status === 'Pending approval' && canSendForApproval(order) && <button type="button"
                    onClick={() => { setNotice(''); setSendOrder(order); }} className={rowPrimaryActionClass}>
                    <Mail size={12} />{approvalSendLabel(order)}
                  </button>}
                  {canCreate && order.status === 'Pending approval' && sendPurchaseOrderToSuppliers && <button type="button"
                    onClick={() => { setNotice(''); setError(''); void generateSupplierLink(order); }} disabled={linkBusy} className={rowActionClass}>
                    {linkBusy ? 'Generating…' : 'Get supplier link'}
                  </button>}
                  {canCreate && order.status === 'Approved' && <button type="button"
                    onClick={() => { void emailPurchaseOrder(order); }} disabled={sendBusy} className={rowPrimaryActionClass}>
                    <Send size={12} />{sendBusy ? 'Sending…' : 'Send to Supplier'}
                  </button>}
                  {canApprove && order.status === 'Pending approval' && order.approval?.status === 'Pending' && <div className="grid grid-cols-2 gap-1.5">
                    <button type="button" onClick={() => decide(order.id, 'Approved')}

                      className="min-h-8 rounded-lg border border-brand bg-white px-2 py-1.5 text-[10px] font-semibold text-black transition hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black focus-visible:ring-offset-1">Approve</button>
                    <button type="button" onClick={() => decide(order.id, 'Rejected')}
                      className="min-h-8 rounded-lg border border-brand bg-white px-2 py-1.5 text-[10px] font-semibold text-black transition hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black focus-visible:ring-offset-1">Reject</button>
                  </div>}
                  {canReceive && ['Approved', 'Partially received'].includes(order.status) && <button type="button"
                    onClick={() => setReceiving(order)} className={rowActionClass}>Receive</button>}
                </div>
              </td>
            </tr>)}
          </tbody>
        </table>
      </div> : <EmptyState>{requestId ? 'No purchase orders for this request yet.' : statusTab === 'All' ? 'No purchase orders are ready.' : `No ${statusTab.toLowerCase()} purchase orders.`}</EmptyState>}
    </PageCard>

    {creating &&     <OrderForm rfqs={scopedRfqs} recommendations={visibleRecommendations}
      initialRfqId={initialRfqId} initialSupplierId={initialSupplierId}
      initialItems={poSelection?.items || linkedRecommendation?.items || []}
      onLoadQuotes={onLoadQuotes}
      onClose={() => { setCreating(false); setPoSelection(null); }} onSubmit={onCreate}
      onSendIntent={async (preview) => { setNotice(''); await prepareSupplierRequest(preview); }} />}
    {receiving && <ReceiptForm order={receiving} items={items} onClose={() => setReceiving(null)} onSubmit={onReceive} />}
    {sendOrder && <SendForApprovalModal order={sendOrder} loadApprovers={loadApprovers} onSend={saveAndSend} onClose={closeSendModal} />}
    {deliveryOrder && <DeliveryHandoffModal key={deliveryOrder.id} order={deliveryOrder}
      stockKeepers={deliveryStockkeepers} busy={sendBusy} showSentLink={showSentLink}
      onClose={() => { setDeliveryOrder(null); setShowSentLink(false); setLinkResult(null); }}
      onSubmit={submitDeliveryHandoff} />}
    {pricingOrder && <SupplierSelectionModal
      order={pricingOrder}
      suppliers={suppliers}
      onSend={(selectedOrder, payload) => sendPurchaseOrderToSuppliers(selectedOrder.id, payload)}
      onClose={() => { setPricingOrder(null); }}
    />}
    {linkResult && !detail && <Modal title="Supplier pricing link" onClose={() => setLinkResult(null)}>
      <div className="space-y-3">
        <p className="text-xs text-black">Share this link with <strong>{linkResult.supplierName || 'the supplier'}</strong>. They can open it and submit prices like an emailed supplier.</p>
        <div className="flex flex-wrap items-center gap-2">
          <input readOnly value={linkResult.link} className="field min-w-0 flex-1 text-[11px]" aria-label="Supplier pricing link" />
          <button type="button" onClick={async () => { try { await navigator.clipboard.writeText(linkResult.link); setNotice('Supplier link copied.'); } catch { setError('Could not copy the link. Copy it manually from the field.'); } }} className="rounded-lg bg-brand px-3 py-2 text-xs font-bold text-black">Copy link</button>
        </div>
        {linkResult.message && <p className="text-[11px] text-black">{linkResult.message}</p>}
        <div className="flex justify-end border-t border-subtle pt-3">
          <button type="button" onClick={() => setLinkResult(null)} className="rounded-lg border border-brand px-4 py-2 text-xs font-bold">Close</button>
        </div>
      </div>
    </Modal>}

    {detailLoading && <Modal title="Opening purchase order" onClose={closeDetail}><div className="py-8 text-center text-xs text-black">Loading official form…</div></Modal>}
    {!detailLoading && detailMode === 'view' && detail && <Modal title={`Official purchase order · ${detail.reference}`} size="xl" onClose={closeDetail}>
      <div className="no-print mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-2">
          <PrintButton label="Print official form" />
          <DownloadButton type="purchaseOrder" id={detail.id} format="pdf" label="Download PDF" />
          <DownloadButton type="purchaseOrder" id={detail.id} format="xlsx" label="Download Excel" />
        </div>
        <div className="flex flex-wrap gap-2">
          {canCreate && detail.status === 'Pending approval' && canSendForApproval(detail) && <button type="button" onClick={() => { setNotice(''); setSendOrder(detail); }} className="inline-flex items-center gap-1.5 rounded-lg border border-brand bg-white px-3 py-2 text-xs font-bold text-black"><Mail size={14} />{approvalSendLabel(detail)}</button>}
          {canCreate && detail.status === 'Pending approval' && sendPurchaseOrderToSuppliers && <button type="button" onClick={() => { setNotice(''); setError(''); setPricingOrder(detail); }} className="inline-flex items-center gap-1.5 rounded-lg border border-brand bg-white px-3 py-2 text-xs font-bold text-black">Get supplier link</button>}
          {canCreate && detail.status === 'Approved' && <button type="button" onClick={() => { void emailPurchaseOrder(detail); }} disabled={sendBusy} className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-3 py-2 text-xs font-bold text-black"><Send size={14} />{sendBusy ? 'Sending…' : 'Send to Supplier'}</button>}
          <button type="button" onClick={closeDetail} className="rounded-lg border border-brand px-3 py-2 text-xs font-bold">Close</button>
        </div>
      </div>
      {canCreate && detail.status === 'Pending approval' && sendPurchaseOrderToSuppliers && <section className="mb-4 rounded-lg border border-brand bg-white p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-[10px] font-extrabold uppercase tracking-widest text-black">Supplier link (no email)</p>
            <p className="mt-1 text-xs text-black">Generate a link for {detail.supplier || 'the supplier'} and share it manually. The supplier can open it and submit prices like an emailed supplier.</p>
          </div>
          <button type="button" onClick={() => { void generateSupplierLink(detail); }} disabled={linkBusy}
            className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-3 py-2 text-xs font-bold text-black disabled:opacity-50">
            {linkBusy ? 'Generating…' : (linkResult?.orderId === detail.id && linkResult?.link ? 'Generate new link' : 'Generate supplier link')}
          </button>
        </div>
        {linkResult?.orderId === detail.id && linkResult?.link && <div className="mt-3 flex flex-wrap items-center gap-2">
          <input readOnly value={linkResult.link} className="field min-w-0 flex-1 text-[11px]" aria-label="Supplier pricing link" />
          <button type="button" onClick={async () => { try { await navigator.clipboard.writeText(linkResult.link); setNotice('Supplier link copied.'); } catch { setError('Could not copy the link. Copy it manually from the field.'); } }} className="rounded-lg border border-brand px-3 py-2 text-xs font-bold text-black">Copy link</button>
        </div>}
        {linkResult?.orderId === detail.id && linkResult?.message && <p className="mt-2 text-[11px] text-black">{linkResult.message}</p>}
      </section>}
      <div className="max-h-[65vh] overflow-auto rounded-lg border border-brand bg-white p-3">
        <PurchaseOrderDocument order={detail} />
        {detail.supplierPricingAward && <div className="mt-4"><SupplierPricingAwardSummary award={detail.supplierPricingAward} /></div>}
      </div>
    </Modal>}
    {!detailLoading && detailMode === 'edit' && detail && <OrderEditForm order={detail} onClose={() => setDetailMode('view')} onSubmit={saveEdit}
      onSendIntent={async (preview) => { setNotice(''); await prepareSupplierRequest(preview); }} />}
  </>;
}
