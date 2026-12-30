import ViewButton from '../ui/ViewButton.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Copy, Download, MessageSquare, Plus, Printer, RefreshCw, X } from 'lucide-react';
import StatusBadge from '../ui/StatusBadge.jsx';
import Breadcrumbs from '../ui/Breadcrumbs.jsx';
import DownloadButton from '../ui/DownloadButton.jsx';
import PrintButton from '../ui/PrintButton.jsx';
import ReportToolbar from '../ui/ReportToolbar.jsx';
import Modal from '../ui/Modal.jsx';
import { amountInput, currency, dateLabel, dateTimeLabel } from '../../utils/format.js';
import { destinationForRequestType, normalizeRequestType, requestTypeLabel } from '../../utils/requestType.js';
import { canAccessPage } from '../../utils/access.js';
import { requisitionDisplayReference } from '../../utils/requisitionDisplay.js';
import { statusLabel } from '../../utils/status.js';
import { EmptyState, ErrorState, KeyValue, LoadingState, TableScroll, primaryButtonClass, secondaryButtonClass } from './PortalUi.jsx';

const PORTAL_LABELS = {
  finance: 'Finance',
  hod: 'Head of Department',
  'petty-cash': 'Petty Cash'
};

const PETTY_CASH_INSTRUCTIONS_REPORT = {
  exportKey: 'pettyCashPayments',
  title: 'Petty Cash instructions',
  fields: [],
  defaultField: ''
};
const PETTY_CASH_PAYMENT_RECORDS_REPORT = {
  exportKey: 'pettyCashPaymentRecords',
  title: 'Petty Cash payment records',
  fields: [],
  defaultField: ''
};
const PETTY_CASH_LEDGER_REPORT = {
  exportKey: 'pettyCashLedger',
  title: 'Petty Cash ledger',
  fields: [],
  defaultField: ''
};

function localDate() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function idempotencyKey() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

function validMomoPhoneNumber(value) {
  const digits = value.replace(/\D/g, '');
  const minimumDigits = value.startsWith('+') ? 8 : 7;
  return /^\+?[0-9](?:[0-9\s()-]*[0-9])?$/.test(value)
    && digits.length >= minimumDigits && digits.length <= 15;
}

function Stat({ label, value, note, onClick }) {
  return <button type="button" onClick={onClick} className="min-h-36 rounded-2xl border border-brand bg-white p-5 text-left shadow-sm transition hover:border-accent-border hover:bg-accent-tint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-focus">
    <div className="text-[11px] font-extrabold uppercase tracking-wide text-black">{label}</div>
    <div className="display-font mt-5 text-3xl font-extrabold text-black">{value ?? 0}</div>
    <div className="mt-2 text-xs text-black">{note}</div>
  </button>;
}

function ColumnChart({ title, columns }) {
  const grouped = columns.some((column) => Array.isArray(column.values));
  const valuesForColumn = (column) => column.values || [{
    label: 'Total', value: column.value, color: column.color
  }];
  const maximum = Math.max(...columns.flatMap((column) =>
    valuesForColumn(column).map((value) => Number(value.value) || 0)
  ), 1);
  const series = grouped
    ? [...new Map(columns.flatMap((column) => valuesForColumn(column))
      .map((value) => [value.label, value])).values()]
    : [];

  return <Panel title={title}>
    {columns.length ? <div className="overflow-x-auto overflow-y-hidden">
      {grouped && <div className="mb-4 flex flex-wrap justify-center gap-x-5 gap-y-2">
        {series.map((item) => <span key={item.label} className="inline-flex items-center gap-2 text-xs font-bold">
          <span className={`h-3 w-3 rounded-sm ${item.color}`} />{item.label}
        </span>)}
      </div>}
      <div role="img" aria-label={columns.map((column) =>
        `${column.label}: ${valuesForColumn(column).map((value) => `${value.label} ${value.value}`).join(', ')}`
      ).join('; ')}
        className="grid w-full gap-4 px-2"
        style={{
          gridTemplateColumns: `repeat(${columns.length}, minmax(5rem, 1fr))`,
          minWidth: `${Math.max(columns.length * 96, 240)}px`
        }}>
        {columns.map((column) => <div key={column.label} className="flex min-w-0 flex-col items-center gap-2">
          <span className="flex justify-center gap-3 text-sm font-extrabold tabular-nums">
            {valuesForColumn(column).map((value) =>
              <span key={value.label}>{value.value}</span>
            )}
          </span>
          <div className="flex h-40 w-full items-end justify-center gap-1 border-b border-l border-subtle bg-[linear-gradient(to_top,transparent_24%,var(--pims-border-subtle)_25%,transparent_26%,transparent_49%,var(--pims-border-subtle)_50%,transparent_51%,transparent_74%,var(--pims-border-subtle)_75%,transparent_76%)]">
            {valuesForColumn(column).map((value) => <div key={value.label}
              className={`w-16 max-w-[42%] rounded-t-lg ${value.color}`}
              style={{ height: `${value.value ? Math.max(8, (value.value / maximum) * 100) : 2}%` }} />
            )}
          </div>
          <span className="max-w-28 break-words text-center text-xs font-bold">{column.label}</span>
        </div>
        )}
      </div>
    </div> : <p className="text-xs text-black">No requests to display yet.</p>}
  </Panel>;
}

function Panel({ title, children, action }) {
  return <section className="overflow-hidden rounded-2xl border border-brand bg-white">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-subtle px-5 py-4">
      <h2 className="text-sm font-extrabold text-black">{title}</h2>
      {action}
    </header>
    <div className="space-y-6 p-5">{children}</div>
  </section>;
}

function Detail({ title, breadcrumbs, children }) {
  return <div className="space-y-5">
    <Breadcrumbs items={breadcrumbs} />
    <Panel title={title}>{children}</Panel>
  </div>;
}

// Plain label/value pairs, matching the profile "Personal information" layout:
// no boxes, borders, colours or backgrounds around the values.
function FormGrid({ values, className = '' }) {
  return <dl className={`grid gap-5 sm:grid-cols-2 ${className}`}>
    {values.filter((item) => item.value !== undefined && item.value !== null && item.value !== '').map((item) =>
      <KeyValue key={item.label} label={item.label}>{item.value}</KeyValue>
    )}
  </dl>;
}

function FileLink({ file, onView, onDownload, busy = false }) {
  return <li className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-brand bg-white px-3 py-2">
    <span className="min-w-0">
      <span className="block truncate text-xs font-bold text-black">{file.fileName}</span>
      <span className="text-[10px] text-black">{file.documentType || file.mimeType} · {Math.ceil(Number(file.fileSize || 0) / 1024)} KB</span>
      {(file.instructionReference || file.paymentReference) && <span className="block text-[10px] text-black">
        {file.instructionReference || file.paymentReference}
      </span>}
    </span>
    <span className="flex gap-3">
      <ViewButton disabled={busy} onClick={() => onView(file)}>Preview</ViewButton>
      <button type="button" disabled={busy} onClick={() => onDownload(file)} className="inline-flex items-center gap-1 text-xs font-bold text-black hover:underline disabled:opacity-50">
      <Download size={14} /> Download
      </button>
    </span>
  </li>;
}

async function filePayload(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({
      fileName: file.name,
      mimeType: file.type || 'application/octet-stream',
      data: String(reader.result || '')
    });
    reader.onerror = () => reject(new Error('The payment proof could not be read.'));
    reader.readAsDataURL(file);
  });
}

export default function PaymentWorkspace({ portal, page, summary, extras = {}, portalApi, query = {}, user, navigate }) {
  const [rows, setRows] = useState([]);
  const [detail, setDetail] = useState(null);
  const [detailKind, setDetailKind] = useState('');
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('All');
  const [reason, setReason] = useState('');
  const [financeStep, setFinanceStep] = useState('review');
  const [amount, setAmount] = useState('');
  // The amount is entered with the payment method, after Finance approval.
  const validAmount = amount.trim() !== '' && Number.isFinite(Number(amount)) && Number(amount) > 0;
  const [recipient, setRecipient] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('Petty Cash');
  const [bankName, setBankName] = useState('');
  const [bankTransferNumber, setBankTransferNumber] = useState('');
  const [pettyCashUsers, setPettyCashUsers] = useState([]);
  const [assignedUserId, setAssignedUserId] = useState('');
  const [paymentDate, setPaymentDate] = useState(localDate());
  const [paymentReference, setPaymentReference] = useState('');
  const [pettyMethod, setPettyMethod] = useState('MoMo');
  const [momoIdentificationType, setMomoIdentificationType] = useState('');
  const [momoIdentificationValue, setMomoIdentificationValue] = useState('');
  const [handoverDetails, setHandoverDetails] = useState('');
  const [recipientEmail, setRecipientEmail] = useState('');
  const [confirmationMessage, setConfirmationMessage] = useState('');
  const [confirmationLink, setConfirmationLink] = useState('');
  const [remarks, setRemarks] = useState('');
  const [proof, setProof] = useState(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [loadingDocumentId, setLoadingDocumentId] = useState('');
  const [historyView, setHistoryView] = useState(false);
  const [showFinanceEmergencyPayments, setShowFinanceEmergencyPayments] = useState(false);
  const [financeEmergencyPayments, setFinanceEmergencyPayments] = useState([]);
  const [financeEmergencyPaymentDetail, setFinanceEmergencyPaymentDetail] = useState(null);
  const [loadingFinanceEmergencyPayments, setLoadingFinanceEmergencyPayments] = useState(false);
  const [emergencyFormOpen, setEmergencyFormOpen] = useState(false);
  const [emergencyDetail, setEmergencyDetail] = useState(null);
  const [emergencySearch, setEmergencySearch] = useState('');
  const [emergencyStatusFilter, setEmergencyStatusFilter] = useState('All');
  const [emergencyFormError, setEmergencyFormError] = useState('');
  const [emergencySubmitting, setEmergencySubmitting] = useState(false);
  const emptyEmergencyItem = () => ({ itemName: '', description: '', quantity: '1', unit: 'unit' });
  const [emergencyForm, setEmergencyForm] = useState({
    title: '', description: '', requestType: '', requestedDate: localDate(), amount: '',
    recipientName: '', recipientEmail: '', paymentMethodChoice: '', paymentDetails: '',
    items: [emptyEmergencyItem()]
  });
  const submissionKey = useRef(idempotencyKey());
  const previewFrame = useRef(null);
  const stats = summary?.stats || {};

  useEffect(() => {
    if (!preview?.url) return undefined;
    return () => URL.revokeObjectURL(preview.url);
  }, [preview]);

  useEffect(() => {
    if (portal === 'finance') setRows(extras.paymentRequests || []);
    else if (portal === 'hod') setRows(page === 'Payment Requests' ? extras.paymentRequests || [] : extras.hodRequests || []);
    else if (portal === 'petty-cash') setRows(
      page === 'Instructions' ? extras.instructions || []
        : page === 'Emergency Requests' ? extras.emergencyRequests || []
        : page === 'Payment Records' || page === 'Reports' ? extras.payments || []
          : page === 'All Documents' ? extras.paymentDocuments || [] : extras.entries || []
    );
  }, [extras, page, portal]);

  const filteredRows = useMemo(() => {
    const term = search.trim().toLowerCase();
    return rows.filter((row) => {
      const status = row.status || row.instructionStatus || row.paymentStatus || '';
      return (statusFilter === 'All' || status === statusFilter)
        && (!term || JSON.stringify(row).toLowerCase().includes(term));
    });
  }, [rows, search, statusFilter]);

  useEffect(() => {
    if (!query.request && !query.instruction) return;
    const open = async () => {
      try {
        if (portal === 'finance' && query.request) await openFinanceRequest(query.request);
        else if (portal === 'hod' && query.request) await openHodPaymentRequest(query.request);
        else if (portal === 'petty-cash' && query.instruction) await openInstruction(query.instruction);
      } catch (exception) {
        setError(exception.message || 'The linked payment record could not be opened.');
      }
    };
    open();
  // Query-linked records should load once when the notification route changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [portal, query.request, query.instruction]);

  useEffect(() => {
    if (detailKind !== 'finance' || detail?.status !== 'Finance Approved') {
      setPettyCashUsers([]);
      setAssignedUserId('');
      return;
    }
    if (financeStep !== 'payment') return;
    let active = true;
    portalApi.getPettyCashUsers()
      .then((response) => {
        if (!active) return;
        const users = response.users || [];
        setPettyCashUsers(users);
        setAssignedUserId((current) => current || (detail.isEmergency
          ? String(detail.requesterId)
          : users.length ? String(users[0].id) : ''));
      })
      .catch((exception) => { if (active) setError(exception.message || 'Petty Cash officers could not be loaded.'); });
    return () => { active = false; };
  // Re-run when Finance reaches the payment step so the officer list loads.
  }, [detail?.id, detail?.status, detailKind, financeStep, portalApi]);

  async function openEmergencyRequestForm() {
    setEmergencyFormOpen(true);
    setEmergencyFormError('');
  }

  async function submitEmergencyRequest(event) {
    event.preventDefault();
    if (!emergencyForm.requestType) {
      setEmergencyFormError('Select Goods or Service as the request type.');
      return;
    }
    const isServiceRequest = emergencyForm.requestType === 'SERVICE';
    const activeItems = isServiceRequest ? [] : (emergencyForm.items || []).filter((item) =>
      item.itemName.trim() || item.description.trim()
    );
    if (!isServiceRequest && activeItems.length === 0) {
      setEmergencyFormError('Add at least one item for a goods emergency request.');
      return;
    }
    for (const [index, item] of activeItems.entries()) {
      if (!item.itemName.trim()) {
        setEmergencyFormError(`Item ${index + 1} needs a name.`);
        return;
      }
      if (!Number.isFinite(Number(item.quantity)) || Number(item.quantity) < 1) {
        setEmergencyFormError(`Item ${index + 1} needs a quantity of at least 1.`);
        return;
      }
    }
    if (emergencyForm.paymentMethodChoice === 'PHONE_NUMBER'
        && !validMomoPhoneNumber(emergencyForm.paymentDetails.trim())) {
      setEmergencyFormError('Enter a valid MoMo phone number with 7 to 15 digits, including its country code when applicable.');
      return;
    }
    setEmergencySubmitting(true);
    setEmergencyFormError('');
    try {
      const { paymentMethodChoice, paymentDetails, ...requestDetails } = emergencyForm;
      const result = await portalApi.createEmergencyPaymentRequest({
        ...requestDetails,
        items: activeItems.map((item) => ({
          itemName: item.itemName.trim(),
          description: item.description.trim(),
          quantity: Number(item.quantity),
          unit: item.unit || 'unit'
        })),
        paymentMethod: paymentMethodChoice === 'IN_HAND' ? 'In hand' : 'MoMo',
        momoIdentificationType: paymentMethodChoice === 'IN_HAND' ? null : paymentMethodChoice,
        momoIdentificationValue: paymentMethodChoice === 'IN_HAND' ? null : paymentDetails
      });
      setNotice(result.message || 'Emergency payment request sent for Finance review.');
      setEmergencyFormOpen(false);
      setEmergencyForm({
        title: '', description: '', requestType: '', requestedDate: localDate(), amount: '',
        recipientName: '', recipientEmail: '', paymentMethodChoice: '', paymentDetails: '',
        items: [emptyEmergencyItem()]
      });
      await portalApi.reload();
    } catch (exception) {
      setEmergencyFormError(exception.message || 'The emergency payment request could not be submitted.');
    } finally {
      setEmergencySubmitting(false);
    }
  }

  async function openFinanceRequest(requestId) {
    setLoadingDetail(true); setError('');
    try {
      const response = await portalApi.getFinancePaymentRequest(requestId);
      setDetail(response.request);
      setDetailKind('finance');
      setHistoryView(false);
      const approved = response.request.status === 'Finance Approved';
      const bankRecorded = approved && response.request.paymentMethod === 'Bank Transfer' && Boolean(response.request.bankTransferNumber);
      setFinanceStep(bankRecorded ? 'bank-review' : approved ? 'next' : 'review');
      setPaymentMethod(response.request.isEmergency ? 'Petty Cash' : response.request.paymentMethod || 'Petty Cash');
      setBankName(response.request.bankName || '');
      setBankTransferNumber(response.request.bankTransferNumber || '');
      setPettyCashUsers([]);
      setAssignedUserId('');
      const currentAmount = Number(response.request.amount || 0);
      setAmount(currentAmount > 0 ? amountInput(currentAmount) : '');
    } catch (exception) { setError(exception.message || 'Payment request could not be opened.'); }
    finally { setLoadingDetail(false); }
  }

  async function openHodPaymentRequest(requestId) {
    setLoadingDetail(true); setError('');
    try {
      const response = await portalApi.getHodPaymentRequest(requestId);
      setDetail(response.request);
      setDetailKind('hod-payment');
      setHistoryView(false);
    } catch (exception) { setError(exception.message || 'Payment request could not be opened.'); }
    finally { setLoadingDetail(false); }
  }

  async function openHodRequisition(requestId) {
    setLoadingDetail(true); setError('');
    try {
      const response = await portalApi.getHodRequest(requestId);
      const requisition = response.requisition;
      setDetail(requisition);
      setDetailKind('hod-requisition');
      setHistoryView(false);
    } catch (exception) { setError(exception.message || 'Department request could not be opened.'); }
    finally { setLoadingDetail(false); }
  }

  async function openInstruction(instructionId, options = {}) {
    setLoadingDetail(true); setError('');
    if (!options.preserveConfirmation) setNotice('');
    try {
      const response = await portalApi.getPettyCashInstruction(instructionId);
      setDetail(response.instruction);
      setDetailKind('petty');
      setHistoryView(Boolean(options.history));
      const total = Number(response.instruction.amount || 0) - Number(response.instruction.paidAmount || 0);
      setAmount(total > 0 ? amountInput(total) : '');
      setRecipient(response.instruction.recipientName || '');
      setMomoIdentificationType('');
      setMomoIdentificationValue('');
      setHandoverDetails('');
      setRecipientEmail(response.instruction.requesterEmail || '');
      setConfirmationMessage('');
      if (!options.preserveConfirmation) setConfirmationLink('');
    } catch (exception) { setError(exception.message || 'Payment instruction could not be opened.'); }
    finally { setLoadingDetail(false); }
  }

  async function toggleFinanceEmergencyPayments() {
    if (showFinanceEmergencyPayments) {
      setShowFinanceEmergencyPayments(false);
      setError('');
      return;
    }
    setLoadingFinanceEmergencyPayments(true);
    setError('');
    try {
      const response = await portalApi.getFinanceEmergencyPayments();
      setFinanceEmergencyPayments(response.payments || []);
      setShowFinanceEmergencyPayments(true);
    } catch (exception) {
      setError(exception.message || 'Completed emergency payments could not be loaded.');
    } finally {
      setLoadingFinanceEmergencyPayments(false);
    }
  }

  async function runAction(action, callback, financeStepAfterReload = null, successMessage = '') {
    setBusy(true); setError(''); setNotice('');
    try {
      await callback();
      setReason('');
      if (detailKind === 'finance') await openFinanceRequest(detail.id);
      else if (detailKind === 'hod-requisition') await openHodRequisition(detail.id);
      else if (detailKind === 'hod-payment') await openHodPaymentRequest(detail.id);
      else if (detailKind === 'petty') await openInstruction(detail.id, { preserveConfirmation: true });
      if (detailKind === 'finance' && financeStepAfterReload) setFinanceStep(financeStepAfterReload);
      if (action) setRows((current) => current.map((row) => row.id === detail.id ? { ...row, status: action } : row));
      if (successMessage) setNotice(successMessage);
    } catch (exception) {
      const message = exception.message || 'The payment workflow action failed.';
      // A Supervisor may have corrected this request after it was opened.
      // Reload so the HOD decides on the latest saved revision, while keeping
      // the stale-version error visible.
      if (/revised after you opened it/i.test(message) && detailKind === 'hod-requisition') {
        try { await openHodRequisition(detail.id); } catch { /* keep the original failure visible */ }
      }
      setError(message);
    } finally { setBusy(false); }
  }

  async function getDocumentBlob(file) {
    if (file.isSourceDocument) {
      if (portal === 'finance') {
        return portalApi.downloadFinanceSourceDocument(detail.id, file.id);
      }
      if (portal === 'hod') {
        if (detailKind === 'hod-requisition') {
          return portalApi.downloadRequisitionAttachment(detail.id, file.id);
        }
        return portalApi.downloadHodSourceDocument(detail.id, file.id);
      }
      return portalApi.downloadPettyCashSourceDocument(file.instructionId || detail?.id, file.id);
    }
    return portalApi.downloadPaymentDocument(file.id);
  }

  async function openDocumentPreview(file) {
    setPreviewError('');
    setPreview({ file, url: '', mimeType: '', previewable: false });
    setPreviewLoading(true);
    setLoadingDocumentId(`${file.isSourceDocument ? 'source' : 'payment'}-${file.id}`);
    try {
      const blob = await getDocumentBlob(file);
      if (!blob?.size) throw new Error('This document is empty or could not be read.');
      const mimeType = String(blob.type || file.mimeType || 'application/octet-stream').split(';')[0].toLowerCase();
      const previewable = mimeType === 'application/pdf' || mimeType.startsWith('image/')
        || mimeType === 'text/plain' || mimeType === 'text/csv';
      setPreview({ file, url: URL.createObjectURL(blob), mimeType, previewable });
    } catch (exception) {
      setPreviewError(exception.message || 'The selected document could not be opened.');
    } finally {
      setPreviewLoading(false);
      setLoadingDocumentId('');
    }
  }

  async function downloadFile(file) {
    setError('');
    setLoadingDocumentId(`${file.isSourceDocument ? 'source' : 'payment'}-${file.id}`);
    try {
      const blob = await getDocumentBlob(file);
      if (!blob?.size) throw new Error('This document is empty or could not be read.');
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = file.fileName || 'payment-document';
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (exception) { setError(exception.message || 'The document could not be downloaded.'); }
    finally { setLoadingDocumentId(''); }
  }

  function printPreview() {
    try {
      const printWindow = previewFrame.current?.contentWindow;
      if (!printWindow) throw new Error('The preview is not ready to print.');
      printWindow.focus();
      printWindow.print();
    } catch (exception) {
      setPreviewError(exception.message || 'This document could not be printed from the preview.');
    }

    useEffect(() => {
      if (!preview) return undefined;
      const closeOnEscape = (event) => {
        if (event.key === 'Escape') {
          setPreview(null);
          setPreviewError('');
        }
      };
      window.addEventListener('keydown', closeOnEscape);
      return () => window.removeEventListener('keydown', closeOnEscape);
    }, [preview]);
  }

  if (page === 'Finance Dashboard' || page === 'HOD Dashboard' || page === 'Petty Cash Dashboard') {
    const finance = portal === 'finance';
    const hod = portal === 'hod';
    const cards = finance
      ? [
        ['Total Requests Received', stats.total, 'Requests received for Finance review', 'Payment Requests'],
        ['Total Requests Pending', stats.pending, 'Requests requiring a decision', 'Payment Requests'],
        ['Total Requests Accepted (Completed)', Number(stats.approved || 0) + Number(stats.withPettyCash || 0) + Number(stats.completed || 0), 'Accepted requests, including completed', 'Payment Requests']
      ]
      : hod
        ? [
          ['Total Requests Received', stats.total, 'Requests routed to your Department', 'Requests from Supervisors'],
          ['Total Requests Pending', stats.pending, 'Requests awaiting your decision', 'Requests from Supervisors'],
          ['Total Requests Accepted (Completed)', stats.acceptedCompleted, 'Accepted requests, including completed', 'Requests from Supervisors']
        ]
        : [
          ['Total Requests from Finance', stats.total, 'Payment requests received from Finance', 'Instructions'],
          ['Pending Requests', stats.pending, 'Requests still awaiting payment completion', 'Instructions'],
          ['Completed Requests', stats.completed, 'Payments completed', 'Payment Records']
        ];
    // Cards and quick actions only lead to pages the user's permissions open.
    const visibleCards = cards.filter(([, , , target]) => canAccessPage(user, target));
    const workQueuePage = finance ? 'Payment Requests' : hod ? 'Requests from Supervisors' : 'Instructions';
    // Cards only above: the welcome/hero block was removed. The quick-action
    // links stay, placed below the cards.
    return <div className="space-y-6">
      <div className={`grid gap-4 sm:grid-cols-2 ${finance || hod ? 'xl:grid-cols-3' : 'xl:grid-cols-4'}`}>
        {visibleCards.map(([label, value, note, target]) => <Stat key={label} label={label} value={value} note={note} onClick={() => navigate(target)} />)}
      </div>
      {hod && <ColumnChart title="Requests sent by destination" columns={[
        { label: 'Sent to Finance', value: Number(stats.sentToFinance) || 0, color: 'bg-emerald-500' },
        { label: 'Sent to Procurement', value: Number(stats.sentToProcurement) || 0, color: 'bg-sky-600' }
      ]} />}
      {finance && <ColumnChart title="Requests made by departments" columns={(summary?.requestsByDepartment || []).map((request) => ({
        label: request.department,
        value: Number(request.total) || 0,
        color: 'bg-reference'
      }))} />}
      {!finance && !hod && <ColumnChart title="Completed payments by department" columns={(summary?.paymentComparisonByDepartment || []).map((payment) => ({
        label: payment.department,
        values: [
          { label: 'Finance payment', value: Number(payment.financePayments) || 0, color: 'bg-emerald-500' },
          { label: 'Emergency payment', value: Number(payment.emergencyPayments) || 0, color: 'bg-sky-600' }
        ]
      }))} />}
      {(finance || hod) && <div className="flex flex-wrap gap-2">
        {canAccessPage(user, workQueuePage) && <button type="button" onClick={() => navigate(workQueuePage)} className={primaryButtonClass()}>
          Open work queue <ArrowRight size={14} />
        </button>}
        {canAccessPage(user, 'Messages') && <button type="button" onClick={() => navigate('Messages')} className={secondaryButtonClass()}>
          <MessageSquare size={14} /> Messages
        </button>}
      </div>}
      {error && <ErrorState message={error} />}
    </div>;
  }

  if (page === 'Reports') {
    const report = portal === 'finance'
      ? { exportKey: 'financePayments', title: 'Finance payment report', fields: [], defaultField: '' }
      : portal === 'petty-cash'
        ? { exportKey: 'pettyCashPayments', title: 'Petty Cash payment report', fields: [], defaultField: '' }
        : null;
    return <div className="space-y-4">
      <Panel title={`${PORTAL_LABELS[portal]} payment report`}>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-black">Read-only report of recorded payment activity.</p>
          <div className="flex flex-wrap gap-2">
            {report && <ReportToolbar report={report} showDateFilter={false} />}
            <button type="button" onClick={() => portalApi.reload()} className={`no-print ${secondaryButtonClass()}`}><RefreshCw size={14} /> Refresh</button>
          </div>
        </div>
        <TableScroll minWidth={900}>
          <table className="w-full text-left text-xs">
            <thead className="border-b border-subtle text-[10px] uppercase text-black"><tr>
              {['Reference', 'Department', 'Recipient', 'Date', 'Status'].map((head) => <th key={head} className="px-3 py-3">{head}</th>)}
            </tr></thead>
            <tbody className="divide-y divide-subtle">
              {(portal === 'finance' ? (extras.paymentRequests || []) : (extras.payments || [])).map((item) =>
                <tr key={item.id}>
                  <td className="px-3 py-3 font-bold">{item.reference || item.paymentReference || item.instructionReference}</td>
                  <td className="px-3 py-3">{item.department || '—'}</td>
                  <td className="px-3 py-3">{item.recipientName || item.requesterName || '—'}</td>
                  <td className="px-3 py-3">{dateLabel(item.paymentDate || item.createdAt)}</td>
                  <td className="px-3 py-3"><StatusBadge value={item.status || item.paymentStatus || 'Recorded'} /></td>
                </tr>)}
            </tbody>
          </table>
        </TableScroll>
      </Panel>;
    </div>;
  }

  // Petty Cash only: Finance no longer has an All Documents page.
  if (page === 'All Documents' && portal !== 'finance') {
    const documents = extras.paymentDocuments || [];
    return <Panel title="Financial documents and records">
      <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search reference, supplier or status" className="field mb-4 max-w-md bg-white" />
      {error && <ErrorState message={error} />}
      <ul className="space-y-2">{filteredRows.map((file) =>
        <FileLink key={`${file.isSourceDocument ? 'source' : 'payment'}-${file.id}`} file={file}
          busy={loadingDocumentId === `${file.isSourceDocument ? 'source' : 'payment'}-${file.id}`}
          onView={openDocumentPreview} onDownload={downloadFile} />)}</ul>
      {!documents.length && <EmptyState title="No documents available" description="Authorized payment documents will appear here." />}
    </Panel>;
  }

  if (page === 'Ledger') {
    return <Panel title="Petty Cash ledger">
      <div className="mb-4 flex justify-end">
        <ReportToolbar report={PETTY_CASH_LEDGER_REPORT} params={{}} showDateFilter={false} />
      </div>
      {!extras.entries?.length ? <EmptyState title="No ledger activity" description="Recorded payments and fund entries will appear here." /> :
        <TableScroll minWidth={900}><table className="w-full text-left text-xs">
          <thead className="border-b border-subtle text-[10px] uppercase"><tr>{['Date', 'Type', 'Direction', 'Reference', 'Description', 'Recorded balance'].map((head) => <th key={head} className="px-3 py-3">{head}</th>)}</tr></thead>
          <tbody className="divide-y divide-subtle">{extras.entries.map((entry) => <tr key={entry.id}>
            <td className="px-3 py-3">{dateLabel(entry.createdAt)}</td><td className="px-3 py-3">{entry.entryType}</td><td className="px-3 py-3">{entry.direction}</td>
            <td className="px-3 py-3 font-bold">{entry.reference || entry.instructionReference || '—'}</td><td className="px-3 py-3">{entry.description}</td>
            <td className="px-3 py-3">Not tracked</td>
          </tr>)}</tbody>
        </table></TableScroll>}
    </Panel>;
  }

  // The list only renders while no record is open: "View history" loads the
  // instruction detail, which is rendered further down.
  if (page === 'Payment Records' && !detail && !loadingDetail) {
    return <Panel title="Recorded Petty Cash payments">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search request, requester or status" className="no-print field max-w-md bg-white" />
        <ReportToolbar report={PETTY_CASH_PAYMENT_RECORDS_REPORT}
          params={{ search, ...(statusFilter !== 'All' ? { status: statusFilter } : {}) }}
          showDateFilter={false} />
      </div>
      {error && <ErrorState message={error} />}
      {!filteredRows.length ? <EmptyState title="No payments recorded" description="Recorded payments awaiting or completed confirmation will appear here." /> :
        <TableScroll minWidth={950}><table className="w-full text-left text-xs">
          <thead className="border-b border-subtle text-[10px] uppercase"><tr>{['Original request', 'Requested by', 'Department', 'Payment date', 'Payment method / MoMo ID', 'Payment status', 'Paid by', 'Action'].map((head) => <th key={head} className="px-3 py-3">{head}</th>)}</tr></thead>
          <tbody className="divide-y divide-subtle">{filteredRows.map((item) => <tr key={item.id}>
            <td className="px-3 py-3 font-bold">{item.requisitionDisplayReference || (item.requisitionId ? requisitionDisplayReference(item) : item.paymentRequestReference)}</td>
            <td className="px-3 py-3">{item.requesterName || '—'}</td>
            <td className="px-3 py-3">{item.department || '—'}</td>
            <td className="px-3 py-3">{dateLabel(item.paymentDate)}</td>
            <td className="px-3 py-3">
              <div>{item.paymentMethod || '—'}</div>
              {item.momoIdentificationType && <div className="mt-1 break-all text-[10px]">
                {item.momoIdentificationType === 'PHONE_NUMBER' ? 'Phone number' : 'MoMo code'}: {item.momoIdentificationValue}
              </div>}
              {item.handoverDetails && <div className="mt-1 break-all text-[10px]">{item.handoverDetails}</div>}
            </td>
            <td className="px-3 py-3"><StatusBadge value={item.paymentStatus} /></td>
            <td className="px-3 py-3">{item.paidByName}</td>
            <td className="px-3 py-3"><ViewButton onClick={() => openInstruction(item.instructionId, { history: true })}>View history</ViewButton></td>
          </tr>)}</tbody>
        </table></TableScroll>}
    </Panel>;
  }

  const isHodDepartmentQueue = portal === 'hod' && page === 'Requests from Supervisors';
  const isPettyInstructionQueue = portal === 'petty-cash' && page === 'Instructions';
  const isEmergencyRequestPage = portal === 'petty-cash' && page === 'Emergency Requests';
  const queueTitle = portal === 'finance' ? 'Finance payment requests'
    : portal === 'hod' ? (isHodDepartmentQueue ? 'Requests from Supervisors' : 'Department payment requests')
      : 'Requests from Finance';
  const listRows = filteredRows;
  if (!detail && !loadingDetail && isEmergencyRequestPage) {
    const emergencyRows = extras.emergencyRequests || [];
    const filteredEmergencyRows = emergencyRows.filter((item) => {
      const approvalStatus = String(item.approvalStatus || 'Pending').toLowerCase();
      const term = emergencySearch.trim().toLowerCase();
      const searchableText = [
        item.displayReference, item.reference, item.title, item.description, item.approverName, item.approverEmail,
        item.approvalStatus, item.status, item.requestedPaymentMethod
      ].filter(Boolean).join(' ').toLowerCase();
      return (emergencyStatusFilter === 'All' || approvalStatus === emergencyStatusFilter.toLowerCase())
        && (!term || searchableText.includes(term));
    });
    const exportParams = {
      ...(emergencySearch.trim() ? { search: emergencySearch.trim() } : {}),
      ...(emergencyStatusFilter !== 'All' ? { approvalStatus: emergencyStatusFilter } : {})
    };
    return <>
      <Panel title="Emergency payment requests" action={<button type="button"
        onClick={openEmergencyRequestForm} className={primaryButtonClass()}>
        <Plus size={14} />Make emergency payment request
      </button>}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <input value={emergencySearch} onChange={(event) => setEmergencySearch(event.target.value)}
              placeholder="Search emergency requests" aria-label="Search emergency requests"
              className="field max-w-md bg-white" />
            <select value={emergencyStatusFilter} onChange={(event) => setEmergencyStatusFilter(event.target.value)}
              aria-label="Filter by approval status" className="field max-w-xs bg-white">
              <option value="All">All approval statuses</option>
              <option value="Approved">Approved</option>
              <option value="Rejected">Rejected</option>
            </select>
          </div>
          <div className="flex flex-wrap gap-2">
            <DownloadButton exportKey="pettyCashEmergencyRequests" format="pdf" params={exportParams} />
            <DownloadButton exportKey="pettyCashEmergencyRequests" format="xlsx" params={exportParams} />
          </div>
        </div>
        {!emergencyRows.length
          ? <EmptyState title="No emergency payment requests" description="New requests appear as pending until the approver decides." />
          : !filteredEmergencyRows.length
            ? <EmptyState title="No matching emergency requests" description="Try changing the search or approval status filter." />
            : <TableScroll minWidth={1150}><table className="w-full text-left text-xs">
            <thead className="border-b border-subtle text-[10px] uppercase"><tr>
              {['Reference', 'Title', 'Amount', 'Date requested', 'Approver', 'Approval status', 'Payment status', 'Payment method used', 'Action'].map((head) =>
                <th key={head} className="px-3 py-3">{head}</th>)}
            </tr></thead>
            <tbody className="divide-y divide-subtle">{filteredEmergencyRows.map((item) => <tr key={item.id}>
              <td className="px-3 py-3 font-bold">{item.displayReference || item.reference}</td>
              <td className="px-3 py-3">{item.title}</td>
              <td className="px-3 py-3">{currency(item.amount, item.currency)}</td>
              <td className="px-3 py-3">{dateLabel(item.requestedDate)}</td>
              <td className="px-3 py-3">{item.approverName || '—'}{item.approverEmail ? <div className="text-[10px]">{item.approverEmail}</div> : null}</td>
              <td className="px-3 py-3"><StatusBadge value={item.approvalStatus || 'Pending'} /></td>
              <td className="px-3 py-3"><StatusBadge value={item.status} /></td>
              <td className="max-w-80 whitespace-normal break-words px-3 py-3">{item.paymentMethodUsed || item.requestedPaymentMethod || '—'}</td>
              <td className="px-3 py-3"><ViewButton onClick={() => setEmergencyDetail(item)}>View details</ViewButton></td>
            </tr>)}</tbody>
          </table></TableScroll>}
      </Panel>
      {emergencyDetail && <Modal title={`Emergency request ${emergencyDetail.displayReference || emergencyDetail.reference}`} size="xl"
        onClose={() => setEmergencyDetail(null)}>
        <div className="space-y-7">
          <section>
            <h3 className="mb-4 text-sm font-extrabold uppercase tracking-wide">Request details</h3>
            <FormGrid className="gap-x-10 gap-y-7 [&_dt]:text-xs [&_dd]:mt-2 [&_dd]:text-sm" values={[
              { label: 'Title', value: emergencyDetail.title },
              { label: 'Reference', value: emergencyDetail.displayReference || emergencyDetail.reference },
              { label: 'Amount', value: currency(emergencyDetail.amount, emergencyDetail.currency) },
              { label: 'Date requested', value: dateLabel(emergencyDetail.requestedDate) },
              { label: 'Description', value: emergencyDetail.description },
              { label: 'Payment method used', value: emergencyDetail.paymentMethodUsed || emergencyDetail.requestedPaymentMethod }
            ]} />
          </section>
          <section>
            <h3 className="mb-4 text-sm font-extrabold uppercase tracking-wide">Approval and payment</h3>
            <FormGrid className="gap-x-10 gap-y-7 [&_dt]:text-xs [&_dd]:mt-2 [&_dd]:text-sm" values={[
              { label: 'Approver', value: emergencyDetail.approverName },
              { label: 'Approver email', value: emergencyDetail.approverEmail },
              { label: 'Approval status', value: <StatusBadge value={emergencyDetail.approvalStatus || 'Pending'} /> },
              ...(emergencyDetail.approvalStatus === 'Approved' && emergencyDetail.approvedAt
                ? [{ label: 'Approved date and time', value: dateTimeLabel(emergencyDetail.approvedAt) }]
                : []),
              { label: 'Payment status', value: <StatusBadge value={emergencyDetail.status} /> }
            ]} />
          </section>
        </div>
      </Modal>}
      {emergencyFormOpen && <Modal title="Emergency payment request" size="xl"
        onClose={() => !emergencySubmitting && setEmergencyFormOpen(false)} dismissible={!emergencySubmitting}>
        <form onSubmit={submitEmergencyRequest} className="space-y-5">
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-black">
            Choose another user who will receive a secure approval link by email.
          </p>

          <section className="space-y-4">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-widest text-black">Request details</p>
              <p className="mt-1 text-xs text-black">Enter the emergency request information.</p>
            </div>
            <label className="block text-xs font-bold">Request title
              <input required maxLength={180} value={emergencyForm.title}
                onChange={(event) => setEmergencyForm({ ...emergencyForm, title: event.target.value })}
                className="field mt-1.5 w-full bg-white" placeholder="e.g. Urgent office supplies" />
            </label>
            <label className="block text-xs font-bold">Description / justification
              <textarea required maxLength={5000} rows={4} value={emergencyForm.description}
                onChange={(event) => setEmergencyForm({ ...emergencyForm, description: event.target.value })}
                className="field mt-1.5 h-auto min-h-[110px] w-full bg-white py-2.5" placeholder="Explain why this emergency payment is needed" />
            </label>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block text-xs font-bold">Request type
                <select required value={emergencyForm.requestType}
                  onChange={(event) => setEmergencyForm({ ...emergencyForm, requestType: event.target.value })}
                  className="field mt-1.5 w-full bg-white">
                  <option value="">Select request type</option>
                  <option value="GOODS">Goods</option>
                  <option value="SERVICE">Service</option>
                </select>
              </label>
              <label className="block text-xs font-bold">Date requested
                <input required type="date" value={emergencyForm.requestedDate}
                  onChange={(event) => setEmergencyForm({ ...emergencyForm, requestedDate: event.target.value })}
                  className="field mt-1.5 w-full bg-white" />
              </label>
            </div>
            <label className="block text-xs font-bold">Amount (RWF)
              <input required type="number" min="0.01" step="0.01" value={emergencyForm.amount}
                onChange={(event) => setEmergencyForm({ ...emergencyForm, amount: event.target.value })}
                className="field mt-1.5 w-full bg-white" placeholder="0.00" />
            </label>
          </section>

          {emergencyForm.requestType === 'GOODS' && <section className="space-y-4 border-t border-subtle pt-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-widest text-black">Items</p>
                <p className="mt-1 text-xs text-black">Add the items needed for this goods request.</p>
              </div>
              <button type="button" onClick={() => setEmergencyForm((current) => ({
                ...current,
                items: [...(current.items || []), emptyEmergencyItem()]
              }))} className={secondaryButtonClass()}><Plus size={14} />Add item</button>
            </div>
            <div className="space-y-3">
              {(emergencyForm.items || []).map((item, index) => (
                <div key={index} className="rounded-xl border border-slate-200 bg-white p-3">
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <p className="text-xs font-bold text-black">Item {index + 1}</p>
                    {(emergencyForm.items || []).length > 1 && <button type="button"
                      onClick={() => setEmergencyForm((current) => ({
                        ...current,
                        items: current.items.filter((_, i) => i !== index)
                      }))}
                      className="text-xs font-semibold text-black hover:underline">Remove</button>}
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block text-xs font-bold">Item name
                      <input value={item.itemName}
                        onChange={(event) => setEmergencyForm((current) => ({
                          ...current,
                          items: current.items.map((row, i) => i === index ? { ...row, itemName: event.target.value } : row)
                        }))}
                        className="field mt-1.5 w-full bg-white" placeholder="Item name" />
                    </label>
                    <label className="block text-xs font-bold">Quantity
                      <input type="number" min="1" step="1" value={item.quantity}
                        onChange={(event) => setEmergencyForm((current) => ({
                          ...current,
                          items: current.items.map((row, i) => i === index ? { ...row, quantity: event.target.value } : row)
                        }))}
                        className="field mt-1.5 w-full bg-white" />
                    </label>
                    <label className="block text-xs font-bold">Unit
                      <input value={item.unit}
                        onChange={(event) => setEmergencyForm((current) => ({
                          ...current,
                          items: current.items.map((row, i) => i === index ? { ...row, unit: event.target.value } : row)
                        }))}
                        className="field mt-1.5 w-full bg-white" placeholder="e.g. pcs, box" />
                    </label>
                    <label className="block text-xs font-bold">Description
                      <input value={item.description}
                        onChange={(event) => setEmergencyForm((current) => ({
                          ...current,
                          items: current.items.map((row, i) => i === index ? { ...row, description: event.target.value } : row)
                        }))}
                        className="field mt-1.5 w-full bg-white" placeholder="Optional description" />
                    </label>
                  </div>
                </div>
              ))}
            </div>
          </section>}

          <section className="space-y-4 border-t border-subtle pt-4">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-widest text-black">Approver &amp; payment</p>
              <p className="mt-1 text-xs text-black">Select the approver and the payment method for this emergency request.</p>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block text-xs font-bold">Approver name
                <input required maxLength={150} value={emergencyForm.recipientName}
                  onChange={(event) => setEmergencyForm({ ...emergencyForm, recipientName: event.target.value })}
                  className="field mt-1.5 w-full bg-white" placeholder="Approver full name" />
              </label>
              <label className="block text-xs font-bold">Approver email
                <input required type="email" maxLength={190} value={emergencyForm.recipientEmail}
                  onChange={(event) => setEmergencyForm({ ...emergencyForm, recipientEmail: event.target.value })}
                  className="field mt-1.5 w-full bg-white" placeholder="name@example.com" />
              </label>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block text-xs font-bold">Payment method
                <select required value={emergencyForm.paymentMethodChoice} onChange={(event) => setEmergencyForm({
                    ...emergencyForm, paymentMethodChoice: event.target.value, paymentDetails: ''
                })} className="field mt-1.5 w-full bg-white">
                    <option value="">Choose a payment method</option>
                    <option value="PHONE_NUMBER">Phone number</option>
                    <option value="IN_HAND">In hand</option>
                    <option value="MOMO_CODE">MoMo code</option>
                </select>
              </label>
              {emergencyForm.paymentMethodChoice === 'PHONE_NUMBER' && <label className="block text-xs font-bold">MoMo phone number
                <input required type="tel" inputMode="tel" autoComplete="tel" maxLength={50}
                    value={emergencyForm.paymentDetails}
                    onChange={(event) => setEmergencyForm({ ...emergencyForm, paymentDetails: event.target.value })}
                    className="field mt-1.5 w-full bg-white" placeholder="+250 7XX XXX XXX" />
              </label>}
              {emergencyForm.paymentMethodChoice === 'MOMO_CODE' && <label className="block text-xs font-bold">MoMo code
                <input required type="text" maxLength={120} value={emergencyForm.paymentDetails}
                    onChange={(event) => setEmergencyForm({ ...emergencyForm, paymentDetails: event.target.value })}
                    className="field mt-1.5 w-full bg-white" placeholder="Enter MoMo code" />
              </label>}
              {emergencyForm.paymentMethodChoice === 'IN_HAND' && <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-black">
                <span className="font-bold">In hand:</span> payment details will be confirmed during disbursement.
              </div>}
            </div>
          </section>

          {emergencyFormError && <ErrorState message={emergencyFormError} />}
          <div className="flex justify-end gap-2 border-t border-subtle pt-4">
            <button type="button" disabled={emergencySubmitting} onClick={() => setEmergencyFormOpen(false)}
              className={secondaryButtonClass()}>Cancel</button>
            <button type="submit" disabled={emergencySubmitting}
              className={primaryButtonClass()}>
              {emergencySubmitting ? 'Sending…' : 'Send for approval'}
            </button>
          </div>
        </form>
      </Modal>}
    </>;
  }
  if (!detail && !loadingDetail && ['Payment Requests', 'Requests from Supervisors', 'Instructions'].includes(page)) {
    if (portal === 'finance' && showFinanceEmergencyPayments) {
      return <div className="space-y-5">
        <Breadcrumbs items={[
          { label: 'Payment Requests', onClick: toggleFinanceEmergencyPayments },
          { label: 'Approved emergency payment requests' }
        ]} />
        <Panel title="Approved emergency payment requests">
        {error && <ErrorState message={error} />}
        {loadingFinanceEmergencyPayments
          ? <LoadingState label="Loading completed emergency payments…" />
          : !financeEmergencyPayments.length
            ? <EmptyState title="No approved emergency payment requests" description="Emergency requests approved by their assigned approver will appear here for Finance review." />
              : <TableScroll minWidth={1250}><table className="w-full text-left text-xs">
              <thead className="border-b border-subtle text-[10px] uppercase"><tr>
                  {['Reference', 'Title', 'Amount', 'Date requested', 'Requested by', 'Approver', 'Approval status', 'Payment status', 'Payment method used', 'Action'].map((head) =>
                  <th key={head} className="px-3 py-3">{head}</th>)}
              </tr></thead>
              <tbody className="divide-y divide-subtle">{financeEmergencyPayments.map((item) => <tr key={item.id}>
                <td className="px-3 py-3 font-bold">{item.displayReference || item.reference}</td>
                <td className="px-3 py-3">{item.title || '—'}</td>
                  <td className="px-3 py-3">{currency(item.amount, item.currency)}</td>
                  <td className="px-3 py-3">{dateLabel(item.requestedDate)}</td>
                <td className="px-3 py-3">{item.requesterName || '—'}</td>
                  <td className="px-3 py-3">{item.approverName || '—'}</td>
                  <td className="px-3 py-3"><StatusBadge value={item.approvalStatus || 'Pending'} /></td>
                  <td className="px-3 py-3"><StatusBadge value={item.paymentStatus} /></td>
                  <td className="px-3 py-3">{item.paymentMethodUsed || item.requestedPaymentMethod || '—'}</td>
                <td className="px-3 py-3"><ViewButton onClick={() => setFinanceEmergencyPaymentDetail(item)}>View details</ViewButton></td>
              </tr>)}</tbody>
            </table></TableScroll>}
        {financeEmergencyPaymentDetail && <Modal title={`Emergency payment ${financeEmergencyPaymentDetail.displayReference || financeEmergencyPaymentDetail.paymentReference || financeEmergencyPaymentDetail.reference}`}
          size="xl" onClose={() => setFinanceEmergencyPaymentDetail(null)}>
          <div className="space-y-7">
            <section>
              <h3 className="mb-4 text-sm font-extrabold uppercase tracking-wide">Emergency request</h3>
              <FormGrid className="gap-x-10 gap-y-7 [&_dt]:text-xs [&_dd]:mt-2 [&_dd]:text-sm" values={[
                { label: 'Request reference', value: financeEmergencyPaymentDetail.displayReference || financeEmergencyPaymentDetail.reference },
                { label: 'Title', value: financeEmergencyPaymentDetail.title },
                { label: 'Requested by', value: financeEmergencyPaymentDetail.requesterName },
                { label: 'Amount requested', value: currency(financeEmergencyPaymentDetail.amount, financeEmergencyPaymentDetail.currency) },
                { label: 'Date requested', value: dateLabel(financeEmergencyPaymentDetail.requestedDate) },
                { label: 'Description', value: financeEmergencyPaymentDetail.description },
                { label: 'Requested payment method', value: financeEmergencyPaymentDetail.requestedPaymentMethod },
                { label: 'Approved by', value: financeEmergencyPaymentDetail.approverName },
                { label: 'Approved at', value: dateTimeLabel(financeEmergencyPaymentDetail.approvedAt) },
                { label: 'Approval status', value: <StatusBadge value={financeEmergencyPaymentDetail.approvalStatus || 'Pending'} /> },
                { label: 'Approval comment', value: financeEmergencyPaymentDetail.approvalComment },
                { label: 'Payment status', value: <StatusBadge value={financeEmergencyPaymentDetail.paymentStatus} /> }
              ]} />
            </section>
          </div>
        </Modal>}
        </Panel>
      </div>;
    }
    return <>
    <Panel title={queueTitle} action={portal === 'finance' && <ViewButton
      disabled={loadingFinanceEmergencyPayments} onClick={toggleFinanceEmergencyPayments}
    >
      {loadingFinanceEmergencyPayments ? 'Loading…' : 'View approved emergency payments'}
    </ViewButton>}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="no-print flex flex-wrap items-center gap-3">
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search reference, Department or recipient" className="field max-w-md bg-white" />
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} aria-label="Filter by status" className="field max-w-xs bg-white">
            <option value="All">All statuses</option>
            {[...new Set(rows.map((item) => item.status || item.instructionStatus || item.paymentStatus).filter(Boolean))]
              .sort().map((status) => <option key={status} value={status}>{statusLabel(status)}</option>)}
          </select>
          <button type="button" onClick={() => portalApi.reload()} className={secondaryButtonClass()}><RefreshCw size={14} /> Refresh</button>
        </div>
        {isPettyInstructionQueue && <ReportToolbar report={PETTY_CASH_INSTRUCTIONS_REPORT}
          params={{ search, ...(statusFilter !== 'All' ? { status: statusFilter } : {}) }}
          showDateFilter={false} />}
      </div>
      {error && <ErrorState message={error} />}
      {!listRows.length ? <EmptyState title="No records found" description="Requests routed to your role will appear here." /> :
        <TableScroll minWidth={isPettyInstructionQueue ? 1100 : 900}><table className="w-full text-left text-xs">
          <thead className="border-b border-subtle text-[10px] uppercase"><tr>
            {(isPettyInstructionQueue
              ? ['Original request', 'Document title', 'Department', 'Amount', 'Received', 'Required by', 'Sent by', 'Status', 'Action']
              : isHodDepartmentQueue
              ? ['Request', 'Requester', 'Department', 'Submitted', 'Status', 'Action']
              : portal === 'finance'
              ? ['Reference', 'Request title', 'Department', 'Recipient', 'Status', 'Action']
              : ['Reference', 'Original request', 'Department', 'Recipient', 'Status', 'Action']).map((head) => <th key={head} className="px-3 py-3">{head}</th>)}
          </tr></thead>
          <tbody className="divide-y divide-subtle">
            {listRows.map((item) => <tr key={item.id}>
              {isPettyInstructionQueue ? <>
                <td className="px-3 py-3 font-bold">{item.requisitionDisplayReference || (item.requisitionId ? requisitionDisplayReference(item) : item.paymentReference)}</td>
                <td className="px-3 py-3">{item.title || '—'}</td>
                <td className="px-3 py-3">{item.department || '—'}</td>
                <td className="px-3 py-3">{currency(item.amount, item.currency)}</td>
                <td className="px-3 py-3">{dateLabel(item.forwardedAt || item.receivedAt)}</td>
                <td className="px-3 py-3">{dateLabel(item.requiredPaymentDate)}</td>
                <td className="px-3 py-3">{item.financeName || '—'}</td>
                <td className="px-3 py-3"><StatusBadge value={item.instructionStatus} /></td>
              </> : isHodDepartmentQueue ? <>
                <td className="px-3 py-3 font-bold">{requisitionDisplayReference(item)}</td>
                <td className="px-3 py-3">{item.requester || item.requesterName || '—'}</td>
                <td className="px-3 py-3">{item.department || '—'}</td>
                <td className="px-3 py-3">{dateLabel(item.submittedAt || item.createdAt)}</td>
                <td className="px-3 py-3"><StatusBadge value={item.status} /></td>
              </> : portal === 'finance' ? <>
                <td className="px-3 py-3 font-bold">{requisitionDisplayReference(item)}</td>
                <td className="px-3 py-3">{item.title || item.purpose || '—'}</td>
                <td className="px-3 py-3">{item.department || '—'}</td>
                <td className="px-3 py-3">{item.recipientName || item.requesterName || '—'}</td>
                <td className="px-3 py-3"><StatusBadge value={item.status} /></td>
              </> : <>
                <td className="px-3 py-3 font-bold">{isHodDepartmentQueue ? (item.displayReference || item.reference) : item.instructionReference || item.reference}</td>
                <td className="px-3 py-3">{isHodDepartmentQueue ? item.requester : item.requisitionDisplayReference || (item.requisitionId ? requisitionDisplayReference(item) : item.paymentReference)}</td>
                <td className="px-3 py-3">{item.department || '—'}</td>
                <td className="px-3 py-3">{item.recipientName || item.requester || '—'}</td>
                <td className="px-3 py-3"><StatusBadge value={item.status || item.instructionStatus} /></td>
              </>}
              <td className="px-3 py-3">
                <ViewButton onClick={() => {
                  if (portal === 'finance') openFinanceRequest(item.id);
                  else if (portal === 'hod' && isHodDepartmentQueue) openHodRequisition(item.id);
                  else if (portal === 'hod') openHodPaymentRequest(item.id);
                  else openInstruction(item.id);
                }}>View details</ViewButton>
              </td>
            </tr>)}
          </tbody>
        </table></TableScroll>}
    </Panel>
    </>;
  }

  if (loadingDetail) return <LoadingState label="Loading payment details…" />;
  if (!detail) return <Panel title={page}><EmptyState title="No record selected" description="Choose a record from the work queue." /></Panel>;

  const backPage = detailKind === 'hod-requisition' ? 'Requests from Supervisors'
    : detailKind === 'petty' && page !== 'Instructions' ? page
      : detailKind === 'petty' ? 'Instructions' : 'Payment Requests';
  // Department requests show the HHR/<department>/<MM>/<YY>/<0001> reference;
  // the stored PR-... value still drives lookups and links.
  const requestReference = detailKind === 'hod-requisition'
    ? requisitionDisplayReference(detail)
    : detail.requisitionDisplayReference || (detail.requisitionId ? requisitionDisplayReference(detail) : detail.reference);
  // Finance reviews the official document itself, with the decision actions
  // directly beneath it, instead of the field-by-field summary.
  const heading =detailKind === 'finance' ? `Payment request ${detail.reference}`
    : detailKind === 'hod-payment' ? `Payment request ${detail.reference}`
      : detailKind === 'hod-requisition' ? `Department request ${requestReference}`
        : `Petty Cash instruction ${detail.instructionReference}`;
  const paymentDocuments = detail.documents || [];
  const sourceDocuments = detail.sourceDocuments || detail.attachments || [];
  const paid = Number(detail.paidAmount || detail.amountPaid || 0);
  const authorized = Number(detail.amount || 0);
  const remaining = Math.max(0, authorized - paid);
  // Finance may forward a Petty Cash instruction without an amount; the officer
  // then enters the amount actually disbursed.
  const openAmount = authorized <= 0 && paid <= 0;
  const isPartial = detail.instructionStatus === 'Partially Paid'
    || detail.paymentStatus === 'Partially Paid' || detail.status === 'Partially Paid';
  const hodRequestType = normalizeRequestType(detail.requestType);
  const hodDestination = destinationForRequestType(hodRequestType);
  const returnToList = () => { setDetail(null); setDetailKind(''); setError(''); navigate(backPage); };

  return <>
    <Detail title={heading} breadcrumbs={[
      { label: backPage, onClick: returnToList },
      { label: heading }
    ]}>
    {error && <ErrorState message={error} />}
    {notice && <p role="status" className="rounded-lg border border-brand bg-white px-4 py-3 text-center text-xs font-semibold text-black">{notice}</p>}
    {detailKind === 'petty' && <div className="no-print flex flex-wrap justify-end gap-2">
      <PrintButton label="Print" />
      <DownloadButton type="pettyCashInstruction" id={detail.id} format="pdf" label="Download PDF" />
      <DownloadButton type="pettyCashInstruction" id={detail.id} format="xlsx" label="Download Excel" />
    </div>}
    {['finance', 'hod-payment'].includes(detailKind) && <div className="no-print flex flex-wrap justify-end gap-2">
      <PrintButton label="Print" />
      <DownloadButton type="paymentRequest" id={detail.id} format="pdf" label="Download PDF" />
      <DownloadButton type="paymentRequest" id={detail.id} format="xlsx" label="Download Excel" />
    </div>}
    {isPartial && <div role="status" className="rounded-lg border border-brand bg-white px-4 py-3 text-xs font-extrabold uppercase tracking-wide text-black">
      Partial payment recorded
    </div>}
    <div className="grid gap-8 lg:grid-cols-2">
    <section>
      <h3 className="mb-3 text-xs font-extrabold uppercase tracking-wide">Request details</h3>
      <FormGrid values={[
        { label: 'Original request', value: requestReference },
        { label: 'Document title', value: detail.title || detail.requisitionTitle },
        { label: 'Department', value: detail.department || detail.departmentName },
        { label: 'Requested by', value: detail.requesterName || detail.requester },
        { label: 'Recipient', value: detail.recipientName },
        ...(detail.isEmergency ? [
          { label: 'Request type', value: 'Emergency Petty Cash' },
          { label: 'Date requested', value: dateLabel(detail.requiredPaymentDate) },
          { label: 'Amount', value: currency(detail.amount, detail.currency) }
        ] : []),
        { label: 'Status', value: <StatusBadge value={detail.status || detail.paymentStatus || detail.instructionStatus} /> },
        { label: 'Purpose', value: detail.purpose || detail.justification },
        { label: 'Received date', value: dateLabel(detail.forwardedAt || detail.receivedAt || detail.createdAt) },
        { label: 'Finance officer', value: detail.financeName },
        ...(detailKind === 'hod-requisition' ? [
          { label: 'Request Type', value: requestTypeLabel(detail.requestType) }
        ] : [])
      ]} />
    </section>
    {['finance', 'hod-payment', 'petty'].includes(detailKind) && <section>
      <h3 className="mb-3 text-xs font-extrabold uppercase tracking-wide">Approval and routing details</h3>
      <FormGrid values={[
        { label: 'HOD decision', value: detail.hodDecision },
        { label: 'HOD decision date', value: dateLabel(detail.hodDecisionAt) },
        { label: 'HOD reviewer', value: detail.hodName },
        { label: 'HOD comments', value: detail.hodComments || detail.hodRejectionReason },
        { label: 'Finance decision', value: detail.financeDecision === 'Approved' ? 'Accepted' : detail.financeDecision },
        { label: 'Finance reviewer', value: detail.financeName },
        { label: 'Finance comments', value: detail.financeReason || detail.financeNotes },
        { label: 'Forwarded to Petty Cash by', value: detail.forwardedByName },
        { label: 'Payment method', value: detail.paymentMethod },
        { label: 'Bank name', value: detail.bankName },
        { label: 'Bank transfer number', value: detail.bankTransferNumber },
        ...(detail.paymentMethod === 'Bank Transfer' && Number(detail.amountPaid) > 0 ? [
          { label: 'Amount paid by bank transfer', value: currency(detail.amountPaid, detail.currency) },
          { label: 'Paid by', value: detail.paidByName }
        ] : []),
        ...(detail.paymentMethod === 'Petty Cash' && Number(detail.pettyCashPaidAmount ?? detail.amountPaid) > 0 ? [
          { label: 'Amount paid by Petty Cash', value: currency(detail.pettyCashPaidAmount ?? detail.amountPaid, detail.currency) },
          { label: 'Paid by', value: detail.paidByName }
        ] : [])
      ]} />
    </section>}
    </div>

    {detail.items?.length > 0 && <section>
      <h3 className="mb-3 mt-2 text-xs font-extrabold uppercase tracking-wide">Requested items</h3>
      <TableScroll minWidth={600}><table className="w-full border-collapse border border-brand text-left text-xs">
        <thead className="text-[10px] uppercase"><tr>{['No', 'Item', 'Description', 'Quantity', 'Unit'].map((head) => <th key={head} className="border border-brand px-3 py-2 font-extrabold">{head}</th>)}</tr></thead>
        <tbody>{detail.items.map((item, index) => <tr key={`${item.itemName}-${index}`}>
          <td className="border border-brand px-3 py-2">{index + 1}</td>
          <td className="border border-brand px-3 py-2 font-semibold">{item.itemName}</td><td className="border border-brand px-3 py-2">{item.description || '—'}</td>
          <td className="border border-brand px-3 py-2">{item.quantity}</td><td className="border border-brand px-3 py-2">{item.unit}</td>
        </tr>)}</tbody>
      </table></TableScroll>
    </section>}

    {sourceDocuments.length > 0 && <section>
      <h3 className="mb-2 text-xs font-extrabold uppercase tracking-wide">Original requisition documents</h3>
      <ul className="space-y-2">
        {sourceDocuments.map((file) => <FileLink key={`source-${file.id}`} file={{ ...file, isSourceDocument: true }}
          busy={loadingDocumentId === `source-${file.id}`} onView={openDocumentPreview} onDownload={downloadFile} />)}
      </ul>
    </section>}
    {paymentDocuments.length > 0 && <section>
      <h3 className="mb-2 text-xs font-extrabold uppercase tracking-wide">Supporting documents and payment proof</h3>
      <ul className="space-y-2">
        {paymentDocuments.map((file) => <FileLink key={`payment-${file.id}`} file={file}
          busy={loadingDocumentId === `payment-${file.id}`} onView={openDocumentPreview} onDownload={downloadFile} />)}
      </ul>
    </section>}

    {detailKind === 'finance' && <section className="space-y-3 rounded-xl border border-brand bg-white p-4">
      <h3 className="text-sm font-extrabold">Finance review</h3>
      {['Pending Finance Review', 'Returned for Clarification'].includes(detail.status) && financeStep === 'review' ? <>
        <label className="block text-xs font-bold">Finance comment (required for every decision)
          <textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={3} className="field mt-1 w-full bg-white" maxLength={3000} />
        </label>
        <div className="flex flex-wrap gap-2">
          <button disabled={busy || !reason.trim()} type="button" onClick={() => runAction('Finance Rejected', () => portalApi.decideFinancePaymentRequest(detail.id, { decision: 'Rejected', reason }))} className={secondaryButtonClass()}>Reject</button>
          <button disabled={busy || !reason.trim()} type="button" onClick={() => runAction('Finance Approved', () => portalApi.decideFinancePaymentRequest(detail.id, { decision: 'Approved', reason }))} className={primaryButtonClass()}>Accept</button>
          <button disabled={busy || !reason.trim()} type="button" onClick={() => runAction('Returned for Clarification', () => portalApi.decideFinancePaymentRequest(detail.id, { decision: 'Returned for Clarification', reason }))} className={secondaryButtonClass()}>Request more information</button>
        </div>
      </> : detail.status === 'Finance Approved' && financeStep === 'next' ? <>
        <p className="text-xs text-black">Finance accepted this request. Continue to choose the payment method and assign it to Petty Cash.</p>
        <button type="button" onClick={() => setFinanceStep('payment')} className={primaryButtonClass()}>Next</button>
      </> : detail.status === 'Finance Approved' && financeStep === 'payment' ? <>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-bold">Payment method
            <select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value)}
              disabled={detail.isEmergency} className="field mt-1 w-full bg-white">
              <option>Petty Cash</option>{!detail.isEmergency && <option>Bank Transfer</option>}
            </select>
          </label>
          {paymentMethod === 'Petty Cash' ? <label className="text-xs font-bold">Assign Petty Cash officer
            <select value={assignedUserId} onChange={(event) => setAssignedUserId(event.target.value)}
              disabled={detail.isEmergency} className="field mt-1 w-full bg-white">
              <option value="">{pettyCashUsers.length ? 'Select an active officer' : 'No active Petty Cash officer found'}</option>
              {pettyCashUsers.map((officer) => <option key={officer.id} value={officer.id}>{officer.name}{officer.email ? ` · ${officer.email}` : ''}</option>)}
            </select>
          </label> : <>
            <label className="text-xs font-bold">Bank name
              <input value={bankName} onChange={(event) => setBankName(event.target.value)} maxLength={150} className="field mt-1 w-full bg-white" placeholder="e.g. Bank of Kigali" />
            </label>
            <label className="text-xs font-bold">Bank transfer number
              <input value={bankTransferNumber} onChange={(event) => setBankTransferNumber(event.target.value)} maxLength={100} className="field mt-1 w-full bg-white" placeholder="Transfer or transaction reference" />
            </label>
            <label className="text-xs font-bold">Payment amount ({detail.currency || 'RWF'})
              <div className="relative mt-1">
                <input type="number" min="0.01" step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} className="field w-full bg-white pr-16" placeholder="0.00" />
                <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs font-bold">{detail.currency || 'RWF'}</span>
              </div>
            </label>
          </>}
        </div>
        {paymentMethod === 'Petty Cash'
          ? <p className="text-[11px] text-black">{detail.isEmergency
            ? 'This emergency request must be assigned back to its requester, who will accept it and record the payment.'
            : 'Approval does not mark the request as paid. Petty Cash must accept, disburse, and save proof before completion.'}</p>
          : <p className="text-[11px] text-black">Recording saves the bank transfer details. You then review them and complete the request.</p>}
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => setFinanceStep('next')} className={secondaryButtonClass()}>Back</button>
          {paymentMethod === 'Petty Cash' ? <button
            disabled={busy || paymentMethod !== 'Petty Cash' || !assignedUserId}
            type="button"
            onClick={() => runAction('Pending Petty Cash Acceptance', async () => {
              await portalApi.setPaymentMethod(detail.id, { method: paymentMethod });
              await portalApi.forwardPaymentToPettyCash(detail.id, assignedUserId);
            })}
            className={primaryButtonClass()}
          >Send to Petty Cash</button> : <button
            disabled={busy || !bankName.trim() || !bankTransferNumber.trim() || !validAmount}
            type="button"
            onClick={() => runAction('', () => portalApi.setPaymentMethod(detail.id, {
              method: 'Bank Transfer', amount, bankName: bankName.trim(), bankTransferNumber: bankTransferNumber.trim()
            }))}
            className={primaryButtonClass()}
          >Record bank transfer</button>}
        </div>
      </> : detail.status === 'Finance Approved' && financeStep === 'bank-review' ? <>
        <p className="text-xs text-black">Bank transfer recorded. Check the details below, then complete the request.</p>
        <FormGrid values={[
          { label: 'Payment method', value: detail.paymentMethod },
          { label: 'Bank name', value: detail.bankName },
          { label: 'Bank transfer number', value: detail.bankTransferNumber },
          { label: 'Amount', value: currency(detail.amount, detail.currency) },
          { label: 'Recorded on', value: dateLabel(detail.paymentMethodSelectedAt) },
          { label: 'Recorded by', value: detail.paymentMethodSelectedByName || user?.name }
        ]} />
        <p className="text-[11px] text-black">Completing marks this request as paid in full and notifies the requester, Supervisor and Head of Department.</p>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => setFinanceStep('payment')} className={secondaryButtonClass()}>Edit details</button>
          <button disabled={busy} type="button" onClick={() => runAction('Payment Completed', () => portalApi.completeBankTransfer(detail.id))} className={primaryButtonClass()}>Complete the request</button>
        </div>
      </> : <p className="text-xs text-black">Finance decision: {detail.financeDecision === 'Approved' ? 'Accepted' : statusLabel(detail.financeDecision || detail.status)}. {detail.financeReason}</p>}
    </section>}

    {detailKind === 'hod-requisition' && ['Forwarded to Head of Department', 'Pending HOD Review'].includes(detail.status) && <section className="space-y-3 rounded-xl border border-brand bg-white p-4">
      <h3 className="text-sm font-extrabold">Head of Department decision</h3>
      <dl className="grid gap-3 text-xs sm:grid-cols-2">
        <div><dt className="font-bold text-black">Request Type</dt><dd className="mt-1">{requestTypeLabel(detail.requestType)}</dd></div>
        <div><dt className="font-bold text-black">Recommended Destination</dt><dd className="mt-1 font-extrabold">{hodDestination || 'No classification'}</dd></div>
        <div><dt className="font-bold text-black">Revision you are reviewing</dt><dd className="mt-1">{Number(detail.revision) || 0}</dd></div>
      </dl>
      <p className="border border-brand bg-white px-3 py-2 text-[11px] leading-5 text-black">
        {hodDestination
          ? `${requestTypeLabel(detail.requestType)} requests are routed automatically to ${hodDestination} after approval.`
          : 'This request has no Goods or Service classification. Ask the Supervisor to correct it before approval.'}
      </p>
      {Number(detail.revision) > 0 && <p className="border border-brand bg-white px-3 py-2 text-[11px] leading-5 text-black">
        This request was revised by the Supervisor (revision {Number(detail.revision)}). Your decision applies to this saved version; if it changes again, you must reopen it before deciding.
      </p>}
      <label className="block text-xs font-bold">Decision note
        <textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={3} className="field mt-1 w-full bg-white" maxLength={2000} />
      </label>
      <div className="flex flex-wrap gap-2">
        <button disabled={busy || !hodDestination} type="button"
          onClick={() => runAction('', () => portalApi.decideHodRequest(detail.id, {
            decision: 'Approve', reason, expectedRevision: detail.revision
          }))}
          className={primaryButtonClass('disabled:opacity-40')}>
          Approve and send to {hodDestination || 'destination'}
        </button>
        <button disabled={busy || !reason.trim()} type="button" onClick={() => runAction('', () => portalApi.decideHodRequest(detail.id, {
          decision: 'Reject', reason, expectedRevision: detail.revision
        }))} className={secondaryButtonClass()}>Reject</button>
        <button disabled={busy || !reason.trim()} type="button" onClick={() => runAction('', () => portalApi.decideHodRequest(detail.id, {
          decision: 'Return', reason, expectedRevision: detail.revision
        }))} className={secondaryButtonClass()}>Return for clarification</button>
      </div>
    </section>}

    {detailKind === 'petty' && <section className="space-y-3 rounded-xl border border-brand bg-white p-4">
      <h3 className="text-sm font-extrabold">Petty Cash action</h3>
      {detail.instructionStatus === 'Pending' && <label className="block text-xs font-bold">Comment to Finance (required for every action)
        <textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={3} maxLength={3000} className="field mt-1 w-full bg-white" placeholder="Explain your decision. Finance receives this comment as a notification." />
      </label>}
      {detail.instructionStatus === 'Pending' && <div className="flex flex-wrap gap-2">
        <button disabled={busy || !reason.trim()} type="button" onClick={() => runAction('In Progress', async () => {
          // Accepting moves straight into payment: no separate "Start payment" step.
          await portalApi.actOnPettyCashInstruction(detail.id, { action: 'Accept', reason });
          await portalApi.actOnPettyCashInstruction(detail.id, { action: 'Start Payment' });
        })} className={primaryButtonClass()}>Accept request</button>
        <button disabled={busy || !reason.trim()} type="button" onClick={() => runAction('Rejected', () => portalApi.actOnPettyCashInstruction(detail.id, { action: 'Reject', reason }))} className={secondaryButtonClass()}>Reject</button>
        <button disabled={busy || !reason.trim()} type="button" onClick={() => runAction('Clarification Requested', () => portalApi.actOnPettyCashInstruction(detail.id, { action: 'Clarification', reason }))} className={secondaryButtonClass()}>Send clarification to Finance</button>
      </div>}
      {['Accepted', 'In Progress', 'Partially Paid'].includes(detail.instructionStatus) && (remaining > 0 || openAmount) && <form className="space-y-3 border-t border-brand pt-4" onSubmit={async (event) => {
        event.preventDefault();
        setNotice('');
        if (pettyMethod === 'MoMo' && momoIdentificationType === 'PHONE_NUMBER'
          && !validMomoPhoneNumber(momoIdentificationValue.trim())) {
          setError('Enter a valid MoMo phone number with 7 to 15 digits, including its country code when applicable.');
          return;
        }
        await runAction('', async () => {
          // Instructions accepted before this change may still be waiting to start.
          if (detail.instructionStatus === 'Accepted') await portalApi.actOnPettyCashInstruction(detail.id, { action: 'Start Payment' });
          const proofData = proof ? await filePayload(proof) : null;
          // The request is recorded as pending until the recipient confirms it.
          const result = await portalApi.recordPettyCashPayment(detail.id, {
            amount: openAmount ? Number(amount).toFixed(2) : remaining.toFixed(2), paymentDate, paymentMethod: pettyMethod, paymentReference, recipientName: recipient, remarks,
            momoIdentificationType: pettyMethod === 'MoMo' ? momoIdentificationType : null,
            momoIdentificationValue: pettyMethod === 'MoMo' ? momoIdentificationValue : null,
            handoverDetails: pettyMethod === 'In hand' ? handoverDetails : null,
            recipientEmail, confirmationMessage,
            proof: proofData, idempotencyKey: submissionKey.current
          });
          const link = result?.confirmation?.link || '';
          setConfirmationLink(link);
          setNotice(link
            ? 'Payment recorded as pending. The confirmation form was sent to the recipient.'
            : result?.confirmation?.recipientEmail
              ? 'Payment recorded as pending. The recipient will confirm it from the secure form.'
              : 'Payment recorded as pending. Share the confirmation link with the recipient.');
          submissionKey.current = idempotencyKey();
          setProof(null); setPaymentReference(''); setRemarks('');
        });
      }}>
        <h4 className="text-xs font-extrabold uppercase tracking-wide">Record actual disbursement</h4>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-bold">Payment date
            <input required type="date" value={paymentDate} onChange={(event) => setPaymentDate(event.target.value)} className="field mt-1 w-full bg-white" />
          </label>
          <label className="text-xs font-bold">Payment method
            <select required value={pettyMethod} onChange={(event) => {
              setPettyMethod(event.target.value);
              setMomoIdentificationType('');
              setMomoIdentificationValue('');
              setError('');
            }} className="field mt-1 w-full bg-white">
              <option value="MoMo">MoMo</option>
              <option value="In hand">In hand</option>
            </select>
          </label>
          {pettyMethod === 'MoMo' && <label className="text-xs font-bold">MoMo identification type
            <select required value={momoIdentificationType} onChange={(event) => {
              setMomoIdentificationType(event.target.value);
              setMomoIdentificationValue('');
              setError('');
            }} className="field mt-1 w-full bg-white">
              <option value="">Select an identification type</option>
              <option value="PHONE_NUMBER">Phone Number</option>
              <option value="MOMO_CODE">MoMo Code</option>
            </select>
          </label>}
          {pettyMethod === 'MoMo' && momoIdentificationType === 'PHONE_NUMBER' && <label className="text-xs font-bold">MoMo phone number
            <input required type="tel" inputMode="tel" autoComplete="tel" maxLength={50}
              value={momoIdentificationValue} onChange={(event) => {
                setMomoIdentificationValue(event.target.value);
                setError('');
              }}
              className="field mt-1 w-full bg-white" placeholder="+250 7XX XXX XXX" />
          </label>}
          {pettyMethod === 'MoMo' && momoIdentificationType === 'MOMO_CODE' && <label className="text-xs font-bold">MoMo Code
            <input required type="text" maxLength={120}
              value={momoIdentificationValue} onChange={(event) => {
                setMomoIdentificationValue(event.target.value);
                setError('');
              }}
              className="field mt-1 w-full bg-white" />
          </label>}
          {pettyMethod === 'In hand' && <label className="text-xs font-bold">In-hand handover details (who received it / where)
            <input type="text" maxLength={1000} value={handoverDetails}
              onChange={(event) => setHandoverDetails(event.target.value)}
              className="field mt-1 w-full bg-white" placeholder="e.g. handed to Jane at the main office" />
          </label>}
          <label className="text-xs font-bold">Amount paid ({detail.currency || 'RWF'})
            {openAmount
              ? <input required type="number" min="0.01" step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} className="field mt-1 w-full bg-white" placeholder="0" aria-label="Amount paid" />
              : <input readOnly type="number" value={amountInput(remaining)} className="field mt-1 w-full bg-white" aria-label="Amount paid (full authorized amount)" />}
          </label>
        </div>
        <label className="block text-xs font-bold">Remarks
          <textarea value={remarks} onChange={(event) => setRemarks(event.target.value)} rows={2} className="field mt-1 w-full bg-white" maxLength={3000} />
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-bold">Recipient email for confirmation (optional)
            <input type="email" value={recipientEmail} onChange={(event) => setRecipientEmail(event.target.value)}
              className="field mt-1 w-full bg-white" placeholder="Defaults to the requester's email" />
          </label>
          <label className="text-xs font-bold">Message included in the confirmation form (optional)
            <input type="text" maxLength={1000} value={confirmationMessage}
              onChange={(event) => setConfirmationMessage(event.target.value)}
              className="field mt-1 w-full bg-white" />
          </label>
        </div>
        <label className="block text-xs font-bold">Proof of payment (optional, maximum 5 MB)
          <input type="file" accept=".pdf,.txt,.csv,.doc,.docx,.xls,.xlsx,.png,.jpg,.jpeg,.webp" onChange={(event) => setProof(event.target.files?.[0] || null)} className="field mt-1 w-full bg-white" />
        </label>
        <button disabled={busy || (openAmount && !validAmount)} type="submit" className={primaryButtonClass()}>Confirm actual payment</button>
        <p className="text-[11px] text-black">{openAmount
          ? 'Confirming records the amount you paid as pending, sends the recipient a confirmation form, and notifies Finance. Attach proof if you have it.'
          : 'Confirming records the full authorized amount as pending, sends the recipient a confirmation form, and notifies Finance. Attach proof if you have it.'}</p>
      </form>}
      {confirmationLink && <div className="rounded-lg border border-brand bg-white p-3">
        <div className="text-xs font-bold">Recipient confirmation form link (copy and share if the email was not delivered)</div>
        <div className="mt-2 flex flex-wrap gap-2">
          <input readOnly value={confirmationLink} className="field min-w-[240px] flex-1 text-[11px]"
            aria-label="Recipient confirmation form link" />
          <button type="button" onClick={async () => {
            try { await navigator.clipboard.writeText(confirmationLink); setNotice('Confirmation link copied.'); }
            catch { setError('Could not copy the link. Copy it manually from the field.'); }
          }} className="rounded-lg border border-brand px-3 py-2 text-xs font-bold">Copy link</button>
        </div>
      </div>}
      {detail.instructionStatus === 'Awaiting Payment Confirmation' && <p role="status" className="text-xs font-semibold text-black">
        Payment recorded as pending. Waiting for the recipient to approve or dispute it from the secure form.
      </p>}
      {detail.instructionStatus === 'Payment Disputed' && <p role="status" className="text-xs font-semibold text-black">
        The recipient disputed this payment. The decision and comment are recorded in the payment history.
      </p>}
      {detail.instructionStatus === 'Completed' && <p role="status" className="text-xs font-semibold text-black">
        Payment confirmed by the recipient. This request is closed and Finance has been notified.
      </p>}
      {detail.instructionStatus === 'Rejected' && <p role="status" className="text-xs font-semibold text-black">
        This request was rejected and returned to Finance.
      </p>}
    </section>}

    {detailKind === 'petty' && (detail.confirmations || []).length > 0 && <section>
      <h3 className="mb-2 text-xs font-extrabold uppercase tracking-wide">Recipient confirmations</h3>
      <TableScroll minWidth={700}><table className="w-full text-left text-xs">
        <thead className="border-b border-subtle text-[10px] uppercase"><tr>{['Recipient', 'Status', 'Payment method details', 'Sent', 'Decision comment'].map((head) => <th key={head} className="px-3 py-2">{head}</th>)}</tr></thead>
        <tbody className="divide-y divide-subtle">{detail.confirmations.map((item) => <tr key={item.id}>
          <td className="px-3 py-2">{item.recipientName}<div className="text-[10px]">{item.recipientEmail}</div></td>
          <td className="px-3 py-2"><StatusBadge value={item.status} /></td>
          <td className="px-3 py-2 break-all">{item.paymentMethod === 'MoMo'
            ? `${item.momoIdentificationType === 'PHONE_NUMBER' ? 'Phone number' : 'MoMo code'}: ${item.momoIdentificationValue}`
            : item.paymentMethod === 'In hand' ? `In hand${item.handoverDetails ? ` — ${item.handoverDetails}` : ''}` : item.paymentMethod}</td>
          <td className="px-3 py-2">{dateLabel(item.sentAt)}</td>
          <td className="px-3 py-2">{item.decisionComment || '—'}</td>
        </tr>)}</tbody>
      </table></TableScroll>
    </section>}
    {(detail.payments || []).length > 0 && <section>
      <h3 className="mb-2 text-xs font-extrabold uppercase tracking-wide">Payment history</h3>
      <TableScroll minWidth={600}><table className="w-full text-left text-xs">
        <thead className="border-b border-subtle text-[10px] uppercase"><tr>{['Date', 'Reference', 'Method', 'MoMo identification', 'Amount', 'Recipient', 'Recorded by'].map((head) => <th key={head} className="px-3 py-2">{head}</th>)}</tr></thead>
        <tbody className="divide-y divide-subtle">{detail.payments.map((payment) => <tr key={payment.id}>
          <td className="px-3 py-2">{dateLabel(payment.paymentDate || payment.createdAt)}</td><td className="px-3 py-2">{payment.paymentReference}</td>
          <td className="px-3 py-2">{payment.paymentMethod || '—'}{payment.handoverDetails
            && <div className="mt-1 break-all text-[10px]">{payment.handoverDetails}</div>}</td>
          <td className="px-3 py-2 break-all">{payment.momoIdentificationType
            ? `${payment.momoIdentificationType === 'PHONE_NUMBER' ? 'Phone number' : 'MoMo code'}: ${payment.momoIdentificationValue}`
            : '—'}</td>
          <td className="px-3 py-2">{currency(payment.amount, detail.currency)}</td>
          <td className="px-3 py-2">{payment.recipientName}</td><td className="px-3 py-2">{payment.paidByName || payment.paidBy}</td>
        </tr>)}</tbody>
      </table></TableScroll>
    </section>}
    {historyView && detailKind === 'petty' && <section>
      <h3 className="mb-3 text-xs font-extrabold uppercase tracking-wide">Full history</h3>
      {!(detail.history || []).length
        ? <p className="text-xs text-black">No actions have been recorded for this request yet.</p>
        : <TableScroll minWidth={800}><table className="w-full border-collapse border border-brand text-left text-xs">
          <thead className="text-[10px] uppercase"><tr>{['#', 'Date', 'Action', 'Done by', 'Role', 'Status change', 'Comment'].map((head) => <th key={head} className="border border-brand px-3 py-2 font-extrabold">{head}</th>)}</tr></thead>
          <tbody>{detail.history.map((entry, index) => <tr key={entry.id}>
            <td className="border border-brand px-3 py-2">{index + 1}</td>
            <td className="border border-brand px-3 py-2 whitespace-nowrap">{dateLabel(entry.createdAt)}</td>
            <td className="border border-brand px-3 py-2 font-semibold">{entry.action}{entry.destination ? ` (${entry.destination})` : ''}</td>
            <td className="border border-brand px-3 py-2">{entry.userName || 'System'}</td>
            <td className="border border-brand px-3 py-2">{entry.userRole ? String(entry.userRole).replaceAll('_', ' ') : '—'}</td>
            <td className="border border-brand px-3 py-2">{entry.previousStatus || entry.newStatus ? `${entry.previousStatus || '—'} → ${entry.newStatus || '—'}` : '—'}</td>
            <td className="border border-brand px-3 py-2">{entry.comments || '—'}</td>
          </tr>)}</tbody>
        </table></TableScroll>}
    </section>}
    </Detail>
    {preview && <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/50 p-3 sm:p-6">
      <section role="dialog" aria-modal="true" aria-labelledby="payment-document-preview-title"
        className="flex max-h-[95vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-brand bg-white shadow-xl">
        <header className="flex items-start justify-between gap-4 border-b border-subtle px-4 py-3 sm:px-6">
          <div className="min-w-0">
            <h2 id="payment-document-preview-title" className="truncate text-sm font-extrabold text-black">Document preview</h2>
            <p className="mt-1 truncate text-xs text-black">{preview.file.fileName}</p>
          </div>
          <button type="button" onClick={() => { setPreview(null); setPreviewError(''); }}
            aria-label="Close document preview" className="rounded-lg border border-brand bg-white p-2 text-black">
            <X size={16} />
          </button>
        </header>
        <div className="min-h-48 flex-1 overflow-auto p-3 sm:p-5">
          {previewLoading ? <LoadingState label="Loading document preview…" />
            : previewError ? <ErrorState message={previewError} />
              : preview.previewable && preview.url
                ? <iframe ref={previewFrame} src={preview.url} title={`Preview of ${preview.file.fileName}`}
                  className="h-[70vh] min-h-64 w-full rounded-lg border border-brand" onError={() => setPreviewError('The selected document could not be displayed.')} />
                : <div className="grid min-h-48 place-items-center text-center text-sm text-black">
                  Preview is not available for this file type. Download the document to open it.
                </div>}
        </div>
        <footer className="flex flex-wrap justify-end gap-2 border-t border-subtle px-4 py-3 sm:px-6">
          {preview.previewable && (preview.mimeType === 'application/pdf' || preview.mimeType.startsWith('image/'))
            && <button type="button" onClick={printPreview} className={secondaryButtonClass()}><Printer size={14} /> Print</button>}
          <button type="button" disabled={previewLoading} onClick={() => downloadFile(preview.file)} className={secondaryButtonClass()}>
            <Download size={14} /> Download
          </button>
          <button type="button" onClick={() => { setPreview(null); setPreviewError(''); }} className={primaryButtonClass()}>Close</button>
        </footer>
      </section>
    </div>}
  </>;
}
