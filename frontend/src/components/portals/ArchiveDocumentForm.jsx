import { useEffect, useMemo, useState } from 'react';
import { FileText, FileUp, Link2, Search, Trash2, X } from 'lucide-react';
import Modal from '../ui/Modal.jsx';
import { api } from '../../services/api.js';
import { attachmentMimeType, filesToAttachments, formatFileSize } from '../../utils/attachments.js';
import { dateLabel } from '../../utils/format.js';
import { primaryButtonClass, secondaryButtonClass } from './PortalUi.jsx';

const DOCUMENT_TYPES = [
  'RFQ',
  'Purchase Order (PO)',
  'Supplier Response / Quotation',
  'Recommendation',
  'Recommendation Justification / Reason',
  'Goods / Supplies Delivery Document',
  'Service Document',
  'Other Procurement Document'
];

const TODAY = new Date().toISOString().slice(0, 10);

const FIELDS = {
  RFQ: [
    { key: 'rfqReference', label: 'RFQ Reference', required: true },
    { key: 'relatedPurchaseRequest', label: 'Related Purchase Request' },
    { key: 'rfqDate', label: 'RFQ Date', type: 'date' },
    { key: 'submissionDeadline', label: 'Submission Deadline', type: 'date' },
    { key: 'invitedSuppliers', label: 'Invited Suppliers', type: 'textarea' }
  ],
  'Purchase Order (PO)': [
    { key: 'poReference', label: 'PO Reference', required: true },
    { key: 'relatedRfq', label: 'Related RFQ' },
    { key: 'supplier', label: 'Supplier' },
    { key: 'poDate', label: 'PO Date', type: 'date' },
    { key: 'totalAmount', label: 'Total Amount', type: 'number' },
    { key: 'currency', label: 'Currency', placeholder: 'RWF' }
  ],
  'Supplier Response / Quotation': [
    { key: 'supplierName', label: 'Supplier Name', required: true },
    { key: 'relatedRfq', label: 'Related RFQ' },
    { key: 'quotationReference', label: 'Quotation Reference', required: true },
    { key: 'submissionDate', label: 'Submission Date', type: 'date' },
    { key: 'quotedAmount', label: 'Quoted Amount', type: 'number' },
    { key: 'currency', label: 'Currency', placeholder: 'RWF' }
  ],
  Recommendation: [
    { key: 'recommendationTitle', label: 'Recommendation Title', required: true },
    { key: 'relatedReference', label: 'Related RFQ or Purchase Request' },
    { key: 'recommendedSupplier', label: 'Recommended Supplier' },
    { key: 'recommendedAmount', label: 'Recommended Amount', type: 'number' },
    { key: 'currency', label: 'Currency', placeholder: 'RWF' }
  ],
  'Recommendation Justification / Reason': [
    { key: 'relatedRecommendation', label: 'Related Recommendation', required: true },
    { key: 'reason', label: 'Reason / Justification', type: 'textarea', required: true, minLength: 10 },
    { key: 'preparedBy', label: 'Prepared By' },
    { key: 'recommendationDate', label: 'Date', type: 'date' }
  ],
  'Goods / Supplies Delivery Document': [
    { key: 'relatedPurchaseOrder', label: 'Related Purchase Order', required: true },
    { key: 'supplier', label: 'Supplier' },
    { key: 'deliveryDate', label: 'Delivery Date', type: 'date' },
    { key: 'itemsDelivered', label: 'Items Delivered', type: 'textarea' },
    { key: 'deliveredQuantities', label: 'Delivered Quantities', type: 'textarea' }
  ],
  'Service Document': [
    { key: 'relatedReference', label: 'Related Service Request or Purchase Order', required: true },
    { key: 'serviceProvider', label: 'Service Provider' },
    { key: 'serviceDescription', label: 'Service Description', type: 'textarea', required: true },
    { key: 'serviceDatePeriod', label: 'Service Date or Period' },
    {
      key: 'serviceAcceptanceEvidence', label: 'Service Completion / Acceptance Evidence', type: 'textarea',
      placeholder: 'Completion certificate, acceptance note or sign-off (attach the evidence file below)'
    }
  ],
  'Other Procurement Document': [
    { key: 'documentTitle', label: 'Document Title', required: true },
    { key: 'documentCategory', label: 'Document Category', required: true },
    { key: 'relatedReference', label: 'Related Purchase Request, RFQ, PO or Supplier' },
    { key: 'descriptionOther', label: 'Description', type: 'textarea' }
  ]
};

const LINK_SOURCES = {
  RFQ: ['rfq'],
  'Purchase Order (PO)': ['purchaseOrder'],
  'Supplier Response / Quotation': ['quotation', 'pricingResponse'],
  Recommendation: ['rfq', 'requisition', 'committeeReview'],
  'Recommendation Justification / Reason': ['committeeReview', 'archivedDocument'],
  'Goods / Supplies Delivery Document': ['goodsReceipt', 'stockMovement'],
  'Service Document': ['paymentRequest', 'pettyInstruction', 'purchaseOrder'],
  'Other Procurement Document': ['requisition', 'rfq', 'purchaseOrder', 'quotation',
    'pricingResponse', 'goodsReceipt', 'paymentRequest', 'archivedDocument']
};

const ALLOWED_FILE_TYPES = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'image/jpeg',
  'image/png'
]);
const MAX_FILES = 5;
const MAX_FILE_BYTES = 5 * 1024 * 1024;

function fieldValue(form, key) {
  return form.metadata[key] ?? '';
}

// Values the system already knows and should not ask the user to type again.
function defaultMetadata(type, user) {
  if (type === 'Recommendation Justification / Reason') {
    return { preparedBy: user?.name || '', recommendationDate: TODAY };
  }
  return {};
}

function supplierFromRecord(record) {
  if (!record) return '';
  if (['quotation', 'pricingResponse'].includes(record.sourceKey)) return record.createdBy || '';
  if (['purchaseOrder', 'goodsReceipt'].includes(record.sourceKey)) {
    const parts = String(record.title || '').split(' · ');
    return parts.length > 1 ? parts.slice(1).join(' · ') : '';
  }
  return '';
}

// Metadata retrieved from an existing procurement record when it is linked.
// Only the fields the selected document type shows are returned, and the form
// keeps any value the user has already typed.
function linkedRecordMetadata(type, record) {
  const amount = Number(record?.amount) > 0 ? String(record.amount) : '';
  const supplier = supplierFromRecord(record);
  const date = record?.createdAt ? String(record.createdAt).slice(0, 10) : '';
  const byType = {
    RFQ: { rfqDate: date },
    'Purchase Order (PO)': { supplier, poDate: date, totalAmount: amount },
    'Supplier Response / Quotation': { supplierName: supplier, submissionDate: date, quotedAmount: amount },
    Recommendation: { recommendedSupplier: supplier, recommendedAmount: amount },
    'Goods / Supplies Delivery Document': { supplier, deliveryDate: date },
    'Service Document': { serviceProvider: supplier }
  };
  const allowed = new Set((FIELDS[type] || []).map((field) => field.key));
  return Object.fromEntries(Object.entries(byType[type] || {})
    .filter(([key, value]) => allowed.has(key) && value));
}

function linkedReferenceField(type) {
  return {
    RFQ: 'rfqReference',
    'Purchase Order (PO)': 'poReference',
    'Supplier Response / Quotation': 'quotationReference',
    Recommendation: 'relatedReference',
    'Recommendation Justification / Reason': 'relatedRecommendation',
    'Goods / Supplies Delivery Document': 'relatedPurchaseOrder',
    'Service Document': 'relatedReference',
    'Other Procurement Document': 'relatedReference'
  }[type] || 'relatedReference';
}

const TYPE_BY_SOURCE = {
  rfq: 'RFQ',
  purchaseOrder: 'Purchase Order (PO)',
  quotation: 'Supplier Response / Quotation',
  pricingResponse: 'Supplier Response / Quotation',
  committeeReview: 'Recommendation',
  goodsReceipt: 'Goods / Supplies Delivery Document',
  stockMovement: 'Goods / Supplies Delivery Document',
  paymentRequest: 'Service Document',
  pettyInstruction: 'Service Document'
};

export function archiveFormTypeForSource(sourceKey, fallbackType = '') {
  if (sourceKey === 'archivedDocument') {
    return DOCUMENT_TYPES.includes(fallbackType) ? fallbackType : '';
  }
  return TYPE_BY_SOURCE[sourceKey] || '';
}

function initialLinkedRecord(document) {
  if (!document || document.sourceKey === 'archivedDocument') return null;
  const recordId = Number(document.recordId);
  if (!Number.isSafeInteger(recordId) || recordId <= 0) return null;
  return {
    sourceKey: document.sourceKey,
    recordId,
    reference: document.reference,
    title: document.title,
    documentType: document.documentType,
    department: document.department,
    createdAt: document.createdAt
  };
}

export default function ArchiveDocumentForm({ user, initialDocument = null, onClose, onSaved, onError }) {
  const seedType = archiveFormTypeForSource(initialDocument?.sourceKey, initialDocument?.documentType);
  const seedLinked = initialLinkedRecord(initialDocument);
  const seedMetadata = seedType && initialDocument?.reference
    ? { [linkedReferenceField(seedType)]: initialDocument.reference } : {};
  const [form, setForm] = useState(() => ({
    documentType: seedType,
    title: initialDocument?.title || '',
    reference: initialDocument?.reference || '',
    description: '',
    documentDate: initialDocument?.createdAt
      ? String(initialDocument.createdAt).slice(0, 10) : TODAY,
    remarks: '',
    relatedReference: initialDocument?.reference || '',
    metadata: seedMetadata
  }));
  const [linked, setLinked] = useState(seedLinked);
  const [linkSearch, setLinkSearch] = useState('');
  const [linkResults, setLinkResults] = useState([]);
  const [linkLoading, setLinkLoading] = useState(false);
  const [linkError, setLinkError] = useState('');
  const [files, setFiles] = useState([]);
  const [fileError, setFileError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const dynamicFields = FIELDS[form.documentType] || [];
  const linkSources = LINK_SOURCES[form.documentType] || [];
  const department = user?.department || user?.departmentName || '';

  useEffect(() => {
    if (!form.documentType || !linkSources.length) { setLinkResults([]); return undefined; }
    let active = true;
    const timer = window.setTimeout(() => {
      setLinkLoading(true);
      setLinkError('');
      api(`/documents/archive/linkable?sourceKeys=${encodeURIComponent(linkSources.join(','))}&search=${encodeURIComponent(linkSearch)}&limit=25`)
        .then((response) => { if (active) setLinkResults(response.records || []); })
        .catch((exception) => { if (active) setLinkError(exception.message || 'Linkable records could not be loaded.'); })
        .finally(() => { if (active) setLinkLoading(false); });
    }, 300);
    return () => { active = false; window.clearTimeout(timer); };
  }, [form.documentType, linkSearch, linkSources.join(',')]);

  function setField(key, value) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function setMeta(key, value) {
    setForm((current) => ({ ...current, metadata: { ...current.metadata, [key]: value } }));
  }

  function chooseType(value) {
    setForm((current) => ({
      ...current, documentType: value, metadata: defaultMetadata(value, user)
    }));
    setLinked(null);
    setLinkSearch('');
    setError('');
  }

  function chooseLinked(record) {
    setLinked(record);
    const referenceField = linkedReferenceField(form.documentType);
    const retrieved = linkedRecordMetadata(form.documentType, record);
    setForm((current) => {
      const metadata = { ...current.metadata };
      for (const [key, value] of Object.entries(retrieved)) {
        if (!String(metadata[key] ?? '').trim()) metadata[key] = value;
      }
      if (record.reference) metadata[referenceField] = record.reference;
      return {
        ...current,
        title: current.title || record.title || '',
        reference: current.reference || record.reference || '',
        description: current.description || record.summary || '',
        documentDate: record.createdAt ? String(record.createdAt).slice(0, 10) : current.documentDate,
        relatedReference: record.reference || current.relatedReference,
        metadata
      };
    });
  }

  function addFiles(event) {
    const chosen = Array.from(event.target.files || []);
    event.target.value = '';
    if (!chosen.length) return;
    const accepted = [];
    const problems = [];
    for (const file of chosen) {
      const type = attachmentMimeType(file);
      if (!ALLOWED_FILE_TYPES.has(type)) {
        problems.push(`${file.name} is not a supported archive file type.`);
      } else if (file.size > MAX_FILE_BYTES) {
        problems.push(`${file.name} is larger than 5 MB.`);
      } else if (!file.size) {
        problems.push(`${file.name} is empty.`);
      } else {
        accepted.push(file);
      }
    }
    const next = [...files, ...accepted];
    if (next.length > MAX_FILES) {
      setFileError(`A maximum of ${MAX_FILES} archive attachments is allowed.`);
      setFiles(next.slice(0, MAX_FILES));
    } else {
      setFileError(problems.join(' '));
      setFiles(next);
    }
  }

  function validate() {
    if (!form.documentType) return 'Select a Document Type.';
    if (!form.title.trim()) return 'Document Title is required.';
    if (!form.reference.trim()) return 'Document Reference is required.';
    if (!form.documentDate) return 'Document Date is required.';
    for (const field of dynamicFields) {
      const value = String(fieldValue(form, field.key) ?? '').trim();
      if (field.required && !value) return `${field.label} is required for ${form.documentType}.`;
      if (field.minLength && value && value.length < field.minLength) {
        return `${field.label} must be at least ${field.minLength} characters.`;
      }
    }
    if (form.documentType === 'Recommendation Justification / Reason'
      && String(form.metadata.reason || '').trim().length < 10) {
      return 'Enter a meaningful recommendation justification of at least 10 characters.';
    }
    return '';
  }

  async function submit(event) {
    event.preventDefault();
    const problem = validate();
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError('');
    try {
      const attachments = files.length ? await filesToAttachments(files) : [];
      const result = await api('/documents/archive/entries', {
        method: 'POST',
        body: JSON.stringify({
          documentType: form.documentType,
          title: form.title,
          reference: form.reference,
          description: form.description,
          documentDate: form.documentDate,
          remarks: form.remarks,
          relatedReference: form.relatedReference,
          justification: form.metadata.reason || '',
          relatedSourceKey: linked?.sourceKey || undefined,
          relatedRecordId: linked?.recordId || undefined,
          metadata: form.metadata,
          attachments
        })
      });
      onSaved?.(result);
      onClose?.();
    } catch (exception) {
      const message = exception.message || 'The document could not be archived.';
      setError(message);
      onError?.(message);
    } finally {
      setBusy(false);
    }
  }

  const selectedType = useMemo(() => DOCUMENT_TYPES.includes(form.documentType) ? form.documentType : '', [form.documentType]);

  return <Modal title="Archive Document" size="xl" onClose={onClose}>
    <form onSubmit={submit} className="space-y-5 text-xs text-black">
      <section className="border border-brand bg-white">
        <h2 className="border-b border-subtle px-4 py-3 text-xs font-extrabold uppercase tracking-wide text-black">Document</h2>
        <div className="space-y-4 p-4">
          <label className="block text-[10px] font-bold text-black">Document Type *
            <select required value={form.documentType} onChange={(event) => chooseType(event.target.value)} className="field mt-1">
              <option value="">Select a document type</option>
              {DOCUMENT_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
            </select>
          </label>

          {selectedType && <>
            <div className="grid gap-3 sm:grid-cols-2">
              {dynamicFields.map((field) => <label key={field.key}
                className={`block text-[10px] font-bold text-black ${field.type === 'textarea' ? 'sm:col-span-2' : ''}`}>
                {field.label}{field.required ? ' *' : ''}
                {field.type === 'textarea'
                  ? <textarea rows={3} required={field.required} value={fieldValue(form, field.key)}
                    onChange={(event) => setMeta(field.key, event.target.value)}
                    placeholder={field.placeholder || ''} className="field mt-1 h-auto w-full py-2" />
                  : <input required={field.required} type={field.type || 'text'} min={field.type === 'number' ? '0' : undefined}
                    value={fieldValue(form, field.key)} onChange={(event) => setMeta(field.key, event.target.value)}
                    placeholder={field.placeholder || ''} className="field mt-1 w-full" />}
                {field.key === 'reason' && <span className="mt-1 block text-[10px] font-normal text-black">
                  This reason is stored as searchable text, not only inside an uploaded file.
                </span>}
              </label>)}
            </div>

            {linkSources.length > 0 && <div className="border border-subtle bg-white">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-subtle px-3 py-2">
                <h3 className="flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wide text-black">
                  <Link2 size={13} />Link an existing procurement record (optional)
                </h3>
                {linked && <button type="button" onClick={() => setLinked(null)}
                  className="inline-flex items-center gap-1 text-[10px] font-bold text-black hover:underline">
                  <X size={11} />Clear link
                </button>}
              </div>
              <div className="p-3">
                <label className="block text-[10px] font-bold text-black">Search existing records
                  <span className="relative mt-1 block">
                    <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-black" />
                    <input value={linkSearch} onChange={(event) => setLinkSearch(event.target.value)}
                      placeholder="Reference, title, supplier or department" className="field pl-9" />
                  </span>
                </label>
                {linked && <div className="mt-2 border border-brand bg-hover px-3 py-2 text-black">
                  <p className="font-semibold">Linked: {linked.reference} · {linked.title}</p>
                  <p className="mt-1 text-[10px]">{linked.documentType} · {linked.department} · {linked.createdBy}
                    {linked.createdAt ? ` · ${dateLabel(linked.createdAt)}` : ''}</p>
                  <p className="mt-1 text-[10px]">
                    The original record, its document and workflow history stay where they are.
                    This archive entry links to them and retrieves their details instead of creating a copy.
                  </p>
                </div>}
                {linkLoading ? <p className="mt-2 text-black">Searching existing records…</p>
                  : linkError ? <p role="alert" className="mt-2 border border-red-300 bg-red-50 px-3 py-2 font-semibold text-black">{linkError}</p>
                    : linkResults.length ? <div className="mt-2 max-h-40 space-y-1 overflow-auto">
                      {linkResults.map((record) => <button key={`${record.sourceKey}-${record.recordId}`} type="button"
                        onClick={() => chooseLinked(record)}
                        className={`w-full border px-2 py-1.5 text-left ${linked && linked.sourceKey === record.sourceKey && Number(linked.recordId) === Number(record.recordId)
                          ? 'border-brand bg-hover' : 'border-subtle bg-white hover:bg-hover'}`}>
                        <span className="block font-bold text-black">{record.reference}</span>
                        <span className="block text-[10px] text-black">{record.documentType} · {record.title} · {record.department}</span>
                      </button>)}
                    </div> : <p className="mt-2 text-black">No matching records in your archive scope.</p>}
              </div>
            </div>}

            <div className="border border-subtle">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-subtle px-3 py-2">
                <h3 className="flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wide text-black">
                  <FileUp size={13} />Supporting files
                </h3>
                <label className={secondaryButtonClass('cursor-pointer')}>
                  Add files
                  <input type="file" multiple accept=".pdf,.doc,.docx,.xls,.xlsx,.jpg,.jpeg,.png"
                    onChange={addFiles} className="sr-only" />
                </label>
              </div>
              <div className="p-3">
                <p className="text-[10px] text-black">PDF, DOC, DOCX, XLS, XLSX, JPG, JPEG or PNG · maximum 5 files · 5 MB each.</p>
                {fileError && <p role="alert" className="mt-2 border border-red-300 bg-red-50 px-3 py-2 font-semibold text-black">{fileError}</p>}
                {files.length ? <ul className="mt-2 space-y-1">
                  {files.map((file, index) => <li key={`${file.name}-${index}`}
                    className="flex flex-wrap items-center justify-between gap-2 border border-subtle px-2 py-1.5">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <FileText size={12} className="shrink-0 text-black" />
                      <span className="min-w-0">
                        <span className="block truncate font-bold text-black">{file.name}</span>
                        <span className="block text-[10px] text-black">{file.type || 'Unknown type'} · {formatFileSize(file.size)}</span>
                      </span>
                    </span>
                    <button type="button" onClick={() => setFiles((current) => current.filter((_, position) => position !== index))}
                      className="inline-flex items-center gap-1 text-[10px] font-bold text-black hover:underline">
                      <Trash2 size={11} />Remove
                    </button>
                  </li>)}
                </ul> : <p className="mt-2 text-black">No files added.</p>}
              </div>
            </div>
          </>}
        </div>
      </section>

      <section className="border border-brand bg-white">
        <h2 className="border-b border-subtle px-4 py-3 text-xs font-extrabold uppercase tracking-wide text-black">Details</h2>
        <div className="grid gap-3 p-4 sm:grid-cols-2">
          <label className="block text-[10px] font-bold text-black">Document Title *
            <input required value={form.title} maxLength={255} onChange={(event) => setField('title', event.target.value)} className="field mt-1 w-full" />
          </label>
          <label className="block text-[10px] font-bold text-black">Document Reference *
            <input required value={form.reference} maxLength={190} onChange={(event) => setField('reference', event.target.value)} className="field mt-1 w-full" />
          </label>
          <label className="block text-[10px] font-bold text-black sm:col-span-2">Description
            <textarea rows={2} value={form.description} onChange={(event) => setField('description', event.target.value)} className="field mt-1 h-auto w-full py-2" />
          </label>
          <label className="block text-[10px] font-bold text-black">Department
            <input readOnly value={department || 'Unassigned'} className="field mt-1 w-full bg-white" />
          </label>
          <label className="block text-[10px] font-bold text-black">Document Date *
            <input required type="date" value={form.documentDate} onChange={(event) => setField('documentDate', event.target.value)} className="field mt-1 w-full" />
            <span className="mt-1 block text-[10px] font-normal text-black">This date determines the archive year, month and day.</span>
          </label>
          <label className="block text-[10px] font-bold text-black">Archived By
            <input readOnly value={user?.name || ''} className="field mt-1 w-full bg-white" />
          </label>
          <label className="block text-[10px] font-bold text-black">Archive Date
            <input readOnly value={dateLabel(new Date())} className="field mt-1 w-full bg-white" />
          </label>
          <label className="block text-[10px] font-bold text-black sm:col-span-2">Related Procurement Reference
            <input value={form.relatedReference} maxLength={190} onChange={(event) => setField('relatedReference', event.target.value)} className="field mt-1 w-full" />
          </label>
          <label className="block text-[10px] font-bold text-black sm:col-span-2">Remarks
            <textarea rows={2} value={form.remarks} onChange={(event) => setField('remarks', event.target.value)} className="field mt-1 h-auto w-full py-2" />
          </label>
        </div>
      </section>

      {error && <p role="alert" className="border border-red-300 bg-red-50 px-4 py-3 font-semibold text-black">{error}</p>}

      <div className="flex flex-wrap justify-end gap-2 border-t border-subtle pt-4">
        <button type="button" disabled={busy} onClick={onClose} className={secondaryButtonClass('disabled:opacity-40')}>Cancel</button>
        <button type="submit" disabled={busy} className={primaryButtonClass('disabled:opacity-40')}>
          {busy ? 'Archiving…' : 'Archive Document'}
        </button>
      </div>
    </form>
  </Modal>;
}
