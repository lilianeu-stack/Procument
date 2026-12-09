import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Download, Eye, FileText, MessageSquare, Printer, RefreshCw, Wallet, X } from 'lucide-react';
import StatusBadge from '../ui/StatusBadge.jsx';
import { currency, dateLabel } from '../../utils/format.js';
import { canAccessPage } from '../../utils/access.js';
import { EmptyState, ErrorState, LoadingState, TableScroll, primaryButtonClass, secondaryButtonClass } from './PortalUi.jsx';

const PORTAL_LABELS = {
  finance: 'Finance',
  hod: 'Head of Department',
  'petty-cash': 'Petty Cash'
};

function localDate() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function idempotencyKey() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

function Stat({ label, value, note, onClick }) {
  return <button type="button" onClick={onClick} className="min-h-36 rounded-2xl border border-brand bg-white p-5 text-left shadow-sm transition hover:border-accent-border hover:bg-accent-tint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-focus">
    <div className="text-[11px] font-extrabold uppercase tracking-wide text-black">{label}</div>
    <div className="display-font mt-5 text-3xl font-extrabold text-black">{value ?? 0}</div>
    <div className="mt-2 text-xs text-black">{note}</div>
  </button>;
}

function Panel({ title, children, action }) {
  return <section className="overflow-hidden rounded-2xl border border-brand bg-white">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-subtle px-5 py-4">
      <h2 className="text-sm font-extrabold text-black">{title}</h2>
      {action}
    </header>
    <div className="p-5">{children}</div>
  </section>;
}

function Detail({ title, onBack, children }) {
  return <div className="space-y-5">
    <button type="button" onClick={onBack} className="inline-flex items-center gap-2 text-sm font-bold text-black hover:underline">
      <ArrowLeft size={16} /> Back to list
    </button>
    <Panel title={title}>{children}</Panel>
  </div>;
}

function InfoGrid({ values }) {
  return <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
    {values.filter((item) => item.value !== undefined && item.value !== null && item.value !== '').map((item) =>
      <div key={item.label} className="rounded-xl border border-brand bg-white p-3">
        <dt className="text-[10px] font-extrabold uppercase tracking-wide text-black">{item.label}</dt>
        <dd className="mt-1 break-words text-sm font-semibold text-black">{item.value}</dd>
      </div>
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
      <button type="button" disabled={busy} onClick={() => onView(file)} className="inline-flex items-center gap-1 text-xs font-bold text-black hover:underline disabled:opacity-50">
        <Eye size={14} /> Preview
      </button>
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
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('All');
  const [reason, setReason] = useState('');
  const [amount, setAmount] = useState('');
  const [recipient, setRecipient] = useState('');
  const [purpose, setPurpose] = useState('');
  const [currencyCode, setCurrencyCode] = useState('RWF');
  const [paymentMethod, setPaymentMethod] = useState('Petty Cash');
  const [pettyCashUsers, setPettyCashUsers] = useState([]);
  const [assignedUserId, setAssignedUserId] = useState('');
  const [paymentDate, setPaymentDate] = useState(localDate());
  const [paymentReference, setPaymentReference] = useState('');
  const [remarks, setRemarks] = useState('');
  const [proof, setProof] = useState(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [loadingDocumentId, setLoadingDocumentId] = useState('');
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
    let active = true;
    portalApi.getPettyCashUsers()
      .then((response) => {
        if (!active) return;
        const users = response.users || [];
        setPettyCashUsers(users);
        if (!assignedUserId && users.length) setAssignedUserId(String(users[0].id));
      })
      .catch((exception) => { if (active) setError(exception.message || 'Petty Cash officers could not be loaded.'); });
    return () => { active = false; };
  }, [assignedUserId, detail?.status, detailKind, portalApi]);

  async function openFinanceRequest(requestId) {
    setLoadingDetail(true); setError('');
    try {
      const response = await portalApi.getFinancePaymentRequest(requestId);
      setDetail(response.request);
      setDetailKind('finance');
      setAmount(String(response.request.amount || ''));
      setRecipient(response.request.recipientName || '');
      setPurpose(response.request.purpose || '');
      setCurrencyCode(response.request.currency || 'RWF');
    } catch (exception) { setError(exception.message || 'Payment request could not be opened.'); }
    finally { setLoadingDetail(false); }
  }

  async function openHodPaymentRequest(requestId) {
    setLoadingDetail(true); setError('');
    try {
      const response = await portalApi.getHodPaymentRequest(requestId);
      setDetail(response.request);
      setDetailKind('hod-payment');
      setAmount(String(response.request.amount || ''));
      setRecipient(response.request.recipientName || '');
      setPurpose(response.request.purpose || '');
      setCurrencyCode(response.request.currency || 'RWF');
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
      setAmount(String(requisition.total || ''));
      setRecipient(requisition.requester || '');
      setPurpose(requisition.justification || requisition.title || '');
      setCurrencyCode('RWF');
    } catch (exception) { setError(exception.message || 'Department request could not be opened.'); }
    finally { setLoadingDetail(false); }
  }

  async function openInstruction(instructionId) {
    setLoadingDetail(true); setError('');
    try {
      const response = await portalApi.getPettyCashInstruction(instructionId);
      setDetail(response.instruction);
      setDetailKind('petty');
      const total = Number(response.instruction.amount || 0) - Number(response.instruction.paidAmount || 0);
      setAmount(total > 0 ? total.toFixed(2) : '');
      setRecipient(response.instruction.recipientName || '');
    } catch (exception) { setError(exception.message || 'Payment instruction could not be opened.'); }
    finally { setLoadingDetail(false); }
  }

  async function runAction(action, callback) {
    setBusy(true); setError('');
    try {
      await callback();
      setReason('');
      if (detailKind === 'finance') await openFinanceRequest(detail.id);
      else if (detailKind === 'hod-requisition') await openHodRequisition(detail.id);
      else if (detailKind === 'hod-payment') await openHodPaymentRequest(detail.id);
      else if (detailKind === 'petty') await openInstruction(detail.id);
      if (action) setRows((current) => current.map((row) => row.id === detail.id ? { ...row, status: action } : row));
    } catch (exception) {
      setError(exception.message || 'The payment workflow action failed.');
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
        ['Waiting for review', stats.pending, 'Requests requiring a decision', 'Payment Requests'],
        ['Approved', stats.approved, 'Awaiting payment method or transfer', 'Payment Requests'],
        ['With Petty Cash', stats.withPettyCash, 'Accepted, in progress or partial', 'Payment Requests'],
        ['Completed', stats.completed, 'Payments with saved proof', 'Reports']
      ]
      : hod
        ? [
          ['Pending review', stats.pending, 'Supervisor-routed requests awaiting your decision', 'Requests from Supervisors'],
          ['Approved', stats.approved, 'Requests routed to Finance or Procurement', 'Requests from Supervisors'],
          ['Rejected', stats.rejected, 'Requests rejected by your review', 'Requests from Supervisors'],
          ['Payment requests', (extras.paymentRequests || []).length, 'Department payments and status', 'Payment Requests']
        ]
        : [
          ['Awaiting acceptance', stats.pendingAcceptance, 'New Finance instructions', 'Instructions'],
          ['Ready to pay', stats.readyToPay, 'Accepted instructions', 'Instructions'],
          ['Partially paid', stats.partiallyPaid, 'Instructions with remaining balances', 'Instructions'],
          ['Completed', stats.completed, 'Payments with saved proof', 'Payment Records']
        ];
    // Cards and quick actions only lead to pages the user's permissions open.
    const visibleCards = cards.filter(([, , , target]) => canAccessPage(user, target));
    const workQueuePage = finance ? 'Payment Requests' : hod ? 'Requests from Supervisors' : 'Instructions';
    return <div className="space-y-6">
      <section className="rounded-2xl border border-brand bg-white p-6 text-black">
        <div className="flex items-start gap-4">
          <span className="grid h-12 w-12 shrink-0 place-items-center rounded-xl border border-reference/25 bg-reference/10"><Wallet size={23} /></span>
          <div>
            <div className="text-[10px] font-extrabold uppercase tracking-[.14em]">{PORTAL_LABELS[portal]} Portal</div>
            <h2 className="display-font mt-2 text-2xl font-extrabold">Welcome, {user?.name?.split(' ')[0] || 'there'}</h2>
            <p className="mt-2 max-w-2xl text-sm leading-6">
              {finance ? 'Review authorized Department payment requests, record a decision, then route approved payments to Petty Cash.' :
                hod ? 'Review Department requests and follow the progress of payments routed through Finance.' :
                  'Accept authorized payment instructions, record actual disbursements, and retain payment proof.'}
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              {canAccessPage(user, workQueuePage) && <button type="button" onClick={() => navigate(workQueuePage)} className={primaryButtonClass()}>
                Open work queue <ArrowRight size={14} />
              </button>}
              {canAccessPage(user, 'Messages') && <button type="button" onClick={() => navigate('Messages')} className={secondaryButtonClass()}>
                <MessageSquare size={14} /> Messages
              </button>}
            </div>
          </div>
        </div>
      </section>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {visibleCards.map(([label, value, note, target]) => <Stat key={label} label={label} value={value} note={note} onClick={() => navigate(target)} />)}
      </div>
      {error && <ErrorState message={error} />}
    </div>;
  }

  if (page === 'Reports') {
    return <div className="space-y-4">
      <Panel title={`${PORTAL_LABELS[portal]} payment report`}>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-black">Read-only report of recorded payment activity.</p>
          <button type="button" onClick={() => portalApi.reload()} className={secondaryButtonClass()}><RefreshCw size={14} /> Refresh</button>
        </div>
        <TableScroll minWidth={900}>
          <table className="w-full text-left text-xs">
            <thead className="border-b border-subtle text-[10px] uppercase text-black"><tr>
              {['Reference', 'Department', 'Recipient', 'Amount', 'Date', 'Status'].map((head) => <th key={head} className="px-3 py-3">{head}</th>)}
            </tr></thead>
            <tbody className="divide-y divide-subtle">
              {(portal === 'finance' ? (extras.paymentRequests || []) : (extras.payments || [])).map((item) =>
                <tr key={item.id}>
                  <td className="px-3 py-3 font-bold">{item.reference || item.paymentReference || item.instructionReference}</td>
                  <td className="px-3 py-3">{item.department || '—'}</td>
                  <td className="px-3 py-3">{item.recipientName || item.requesterName || '—'}</td>
                  <td className="px-3 py-3">{currency(item.amount, item.currency || 'RWF')}</td>
                  <td className="px-3 py-3">{dateLabel(item.paymentDate || item.createdAt)}</td>
                  <td className="px-3 py-3"><StatusBadge value={item.status || item.paymentStatus || 'Recorded'} /></td>
                </tr>)}
            </tbody>
          </table>
        </TableScroll>
      </Panel>
    </div>;
  }

  if (page === 'All Documents') {
    const documents = portal === 'finance'
      ? [
        ...(extras.paymentRequests || []).map((item) => ({ ...item, documentType: 'Payment Request', displayRef: item.reference })),
        ...(extras.purchaseOrders || []).map((item) => ({ ...item, displayRef: item.reference })),
        ...(extras.invoices || []).map((item) => ({ ...item, displayRef: item.reference }))
      ]
      : extras.paymentDocuments || [];
    return <Panel title="Financial documents and records">
      <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search reference, supplier or status" className="field mb-4 max-w-md bg-white" />
      {error && <ErrorState message={error} />}
      {portal === 'finance' ? <TableScroll minWidth={900}>
        <table className="w-full text-left text-xs">
          <thead className="border-b border-subtle text-[10px] uppercase"><tr>{['Type', 'Reference', 'Supplier / Department', 'Amount', 'Status', 'Action'].map((head) => <th key={head} className="px-3 py-3">{head}</th>)}</tr></thead>
          <tbody className="divide-y divide-subtle">
            {documents.filter((item) => JSON.stringify(item).toLowerCase().includes(search.toLowerCase())).map((item) =>
              <tr key={`${item.documentType}-${item.id}`}>
                <td className="px-3 py-3">{item.documentType}</td><td className="px-3 py-3 font-bold">{item.displayRef}</td>
                <td className="px-3 py-3">{item.supplierName || item.department || '—'}</td>
                <td className="px-3 py-3">{currency(item.amount, item.currency || 'RWF')}</td>
                <td className="px-3 py-3"><StatusBadge value={item.status} /></td>
                  <td className="px-3 py-3">
                    {item.documentType === 'Payment Request'
                      ? <button type="button" onClick={() => openFinanceRequest(item.id)} className="font-bold underline">View</button>
                      : <button type="button" onClick={() => navigate('Messages', {
                        referenceType: item.documentType === 'Invoice' ? 'invoice' : 'purchase_order',
                        referenceId: item.id, referenceLabel: item.reference
                      })} className="font-bold underline">Discuss</button>}
                  </td>
              </tr>)}
          </tbody>
        </table>
      </TableScroll> : <ul className="space-y-2">{filteredRows.map((file) =>
        <FileLink key={`${file.isSourceDocument ? 'source' : 'payment'}-${file.id}`} file={file}
          busy={loadingDocumentId === `${file.isSourceDocument ? 'source' : 'payment'}-${file.id}`}
          onView={openDocumentPreview} onDownload={downloadFile} />)}</ul>}
      {!documents.length && <EmptyState title="No documents available" description="Authorized payment documents will appear here." />}
    </Panel>;
  }

  if (page === 'Ledger') {
    return <Panel title="Petty Cash ledger">
      {!extras.entries?.length ? <EmptyState title="No ledger activity" description="Recorded payments and fund entries will appear here." /> :
        <TableScroll minWidth={900}><table className="w-full text-left text-xs">
          <thead className="border-b border-subtle text-[10px] uppercase"><tr>{['Date', 'Type', 'Direction', 'Reference', 'Description', 'Amount', 'Recorded balance'].map((head) => <th key={head} className="px-3 py-3">{head}</th>)}</tr></thead>
          <tbody className="divide-y divide-subtle">{extras.entries.map((entry) => <tr key={entry.id}>
            <td className="px-3 py-3">{dateLabel(entry.createdAt)}</td><td className="px-3 py-3">{entry.entryType}</td><td className="px-3 py-3">{entry.direction}</td>
            <td className="px-3 py-3 font-bold">{entry.reference || entry.instructionReference || '—'}</td><td className="px-3 py-3">{entry.description}</td>
            <td className="px-3 py-3">{currency(entry.amount)}</td>            <td className="px-3 py-3">Not tracked</td>
          </tr>)}</tbody>
        </table></TableScroll>}
    </Panel>;
  }

  if (page === 'Payment Records') {
    return <Panel title="Recorded Petty Cash payments">
      <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search payment reference" className="field mb-4 max-w-md bg-white" />
      {!filteredRows.length ? <EmptyState title="No payments recorded" description="Confirmed payments will appear here." /> :
        <TableScroll minWidth={850}><table className="w-full text-left text-xs">
          <thead className="border-b border-subtle text-[10px] uppercase"><tr>{['Payment reference', 'Instruction', 'Original request', 'Recipient', 'Amount', 'Payment date', 'Paid by', 'Action'].map((head) => <th key={head} className="px-3 py-3">{head}</th>)}</tr></thead>
          <tbody className="divide-y divide-subtle">{filteredRows.map((item) => <tr key={item.id}>
            <td className="px-3 py-3 font-bold">{item.paymentReference}</td><td className="px-3 py-3">{item.instructionReference}</td>
            <td className="px-3 py-3">{item.originalDocumentRef || item.paymentRequestReference}</td><td className="px-3 py-3">{item.recipientName}</td>
            <td className="px-3 py-3">{currency(item.amount, item.currency)}</td><td className="px-3 py-3">{dateLabel(item.paymentDate)}</td><td className="px-3 py-3">{item.paidByName}</td>
            <td className="px-3 py-3"><button type="button" onClick={() => openInstruction(item.instructionId)} className="font-bold underline">View history</button></td>
          </tr>)}</tbody>
        </table></TableScroll>}
    </Panel>;
  }

  const isHodDepartmentQueue = portal === 'hod' && page === 'Requests from Supervisors';
  const isPettyInstructionQueue = portal === 'petty-cash' && page === 'Instructions';
  const queueTitle = portal === 'finance' ? 'Finance payment requests'
    : portal === 'hod' ? (isHodDepartmentQueue ? 'Requests from Supervisors' : 'Department payment requests')
      : 'Petty Cash instructions';
  const listRows = filteredRows;
  if (!detail && !loadingDetail && ['Payment Requests', 'Requests from Supervisors', 'Instructions'].includes(page)) {
    return <Panel title={queueTitle}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search reference, Department or recipient" className="field max-w-md bg-white" />
        <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} aria-label="Filter by status" className="field max-w-xs bg-white">
          <option value="All">All statuses</option>
          {[...new Set(rows.map((item) => item.status || item.instructionStatus || item.paymentStatus).filter(Boolean))]
            .sort().map((status) => <option key={status} value={status}>{status}</option>)}
        </select>
        <button type="button" onClick={() => portalApi.reload()} className={secondaryButtonClass()}><RefreshCw size={14} /> Refresh</button>
      </div>
      {error && <ErrorState message={error} />}
      {!listRows.length ? <EmptyState title="No records found" description="Requests routed to your role will appear here." /> :
        <TableScroll minWidth={isPettyInstructionQueue ? 1500 : 900}><table className="w-full text-left text-xs">
          <thead className="border-b border-subtle text-[10px] uppercase"><tr>
            {(isPettyInstructionQueue
              ? ['Instruction reference', 'Original request', 'Document title', 'Department', 'Requested by', 'Recipient', 'Purpose', 'Amount', 'Received', 'Required by', 'Finance officer', 'Status', 'Action']
              : isHodDepartmentQueue
              ? ['Request', 'Requester', 'Department', 'Submitted', 'Status', 'Action']
              : ['Reference', 'Original request', 'Department', 'Recipient', 'Amount', 'Status', 'Action']).map((head) => <th key={head} className="px-3 py-3">{head}</th>)}
          </tr></thead>
          <tbody className="divide-y divide-subtle">
            {listRows.map((item) => <tr key={item.id}>
              {isPettyInstructionQueue ? <>
                <td className="px-3 py-3 font-bold">{item.instructionReference}</td>
                <td className="px-3 py-3">{item.originalDocumentRef || item.requisitionReference || item.paymentReference}</td>
                <td className="px-3 py-3">{item.title || '—'}</td>
                <td className="px-3 py-3">{item.department || '—'}</td>
                <td className="px-3 py-3">{item.requesterName || '—'}</td>
                <td className="px-3 py-3">{item.recipientName || '—'}</td>
                <td className="max-w-56 px-3 py-3">{item.purpose || '—'}</td>
                <td className="px-3 py-3">{currency(item.amount, item.currency)}</td>
                <td className="px-3 py-3">{dateLabel(item.forwardedAt || item.receivedAt)}</td>
                <td className="px-3 py-3">{dateLabel(item.requiredPaymentDate)}</td>
                <td className="px-3 py-3">{item.financeName || '—'}</td>
                <td className="px-3 py-3"><StatusBadge value={item.instructionStatus} /></td>
              </> : isHodDepartmentQueue ? <>
                <td className="px-3 py-3 font-bold">{item.reference}</td>
                <td className="px-3 py-3">{item.requester || item.requesterName || '—'}</td>
                <td className="px-3 py-3">{item.department || '—'}</td>
                <td className="px-3 py-3">{dateLabel(item.submittedAt || item.createdAt)}</td>
                <td className="px-3 py-3"><StatusBadge value={item.status} /></td>
              </> : <>
                <td className="px-3 py-3 font-bold">{isHodDepartmentQueue ? item.reference : item.instructionReference || item.reference}</td>
                <td className="px-3 py-3">{isHodDepartmentQueue ? item.requester : item.originalDocumentRef || item.requisitionReference || item.paymentReference}</td>
                <td className="px-3 py-3">{item.department || '—'}</td>
                <td className="px-3 py-3">{item.recipientName || item.requester || '—'}</td>
                <td className="px-3 py-3">{isHodDepartmentQueue ? currency(item.total) : currency(item.amount, item.currency)}</td>
                <td className="px-3 py-3"><StatusBadge value={item.status || item.instructionStatus} /></td>
              </>}
              <td className="px-3 py-3">
                <button type="button" onClick={() => {
                  if (portal === 'finance') openFinanceRequest(item.id);
                  else if (portal === 'hod' && isHodDepartmentQueue) openHodRequisition(item.id);
                  else if (portal === 'hod') openHodPaymentRequest(item.id);
                  else openInstruction(item.id);
                }} className="font-bold underline">View details</button>
              </td>
            </tr>)}
          </tbody>
        </table></TableScroll>}
    </Panel>;
  }

  if (loadingDetail) return <LoadingState label="Loading payment details…" />;
  if (!detail) return <Panel title={page}><EmptyState title="No record selected" description="Choose a record from the work queue." /></Panel>;

  const backPage = detailKind === 'hod-requisition' ? 'Requests from Supervisors'
    : detailKind === 'petty' && page !== 'Instructions' ? page
      : detailKind === 'petty' ? 'Instructions' : 'Payment Requests';
  const heading = detailKind === 'finance' ? `Payment request ${detail.reference}`
    : detailKind === 'hod-payment' ? `Payment request ${detail.reference}`
      : detailKind === 'hod-requisition' ? `Department request ${detail.reference}`
        : `Petty Cash instruction ${detail.instructionReference}`;
  const openMessages = () => navigate('Messages', {
    referenceType: detailKind === 'hod-requisition' ? 'requisition' : 'payment_request',
    referenceId: detailKind === 'petty' ? detail.paymentRequestId : detail.id,
    referenceLabel: detailKind === 'petty' ? detail.instructionReference : detail.reference
  });
  const paymentDocuments = detail.documents || [];
  const sourceDocuments = detail.sourceDocuments || detail.attachments || [];
  const paid = Number(detail.paidAmount || detail.amountPaid || 0);
  const authorized = Number(detail.amount || 0);
  const remaining = Math.max(0, authorized - paid);
  const isPartial = detail.instructionStatus === 'Partially Paid'
    || detail.paymentStatus === 'Partially Paid' || detail.status === 'Partially Paid';

  return <>
    <Detail title={heading} onBack={() => { setDetail(null); setDetailKind(''); setError(''); navigate(backPage); }}>
    {error && <ErrorState message={error} />}
    {isPartial && <div role="status" className="rounded-lg border border-brand bg-white px-4 py-3 text-xs font-extrabold uppercase tracking-wide text-black">
      Partial payment · {currency(remaining, detail.currency || 'RWF')} remaining
    </div>}
    <InfoGrid values={[
      { label: 'Original request', value: detail.originalDocumentRef || detail.requisitionReference || detail.reference },
      { label: 'Document title', value: detail.title || detail.requisitionTitle },
      { label: 'Payment reference', value: detail.reference || detail.paymentReference },
      { label: 'Department', value: detail.department || detail.departmentName },
      { label: 'Requested by', value: detail.requesterName || detail.requester },
      { label: 'Recipient', value: detail.recipientName },
      { label: 'Authorized amount', value: currency(detail.amount || detail.total, detail.currency || 'RWF') },
      { label: 'Paid to date', value: currency(paid, detail.currency || 'RWF') },
      { label: 'Remaining', value: currency(remaining, detail.currency || 'RWF') },
      { label: 'Status', value: <StatusBadge value={detail.status || detail.paymentStatus || detail.instructionStatus} /> },
      { label: 'Purpose', value: detail.purpose || detail.justification },
      { label: 'Required payment date', value: dateLabel(detail.requiredPaymentDate || detail.requiredBy) },
      { label: 'Received date', value: dateLabel(detail.forwardedAt || detail.receivedAt || detail.createdAt) },
      { label: 'Finance officer', value: detail.financeName },
      { label: 'Payment method', value: detail.paymentMethod }
    ]} />
    {['finance', 'hod-payment', 'petty'].includes(detailKind) && <section>
      <h3 className="mb-2 text-xs font-extrabold uppercase tracking-wide">Approval and routing details</h3>
      <InfoGrid values={[
        { label: 'HOD decision', value: detail.hodDecision },
        { label: 'HOD decision date', value: dateLabel(detail.hodDecisionAt) },
        { label: 'HOD reviewer', value: detail.hodName },
        { label: 'HOD comments', value: detail.hodComments || detail.hodRejectionReason },
        { label: 'Finance decision', value: detail.financeDecision },
        { label: 'Finance decision date', value: dateLabel(detail.financeDecisionAt || detail.financeReviewedAt) },
        { label: 'Finance reviewer', value: detail.financeName },
        { label: 'Finance comments', value: detail.financeReason || detail.financeNotes },
        { label: 'Forwarded to Petty Cash by', value: detail.forwardedByName },
        { label: 'Instruction received', value: dateLabel(detail.forwardedAt || detail.forwardedToPettyCashAt) }
      ]} />
    </section>}
    <div className="flex flex-wrap gap-2">
      <button type="button" onClick={openMessages} className={secondaryButtonClass()}><MessageSquare size={14} /> Discuss this payment</button>
      {detailKind === 'finance' && detail.requisitionId && <button type="button" onClick={() => navigate('All Documents')} className={secondaryButtonClass()}><FileText size={14} /> All Documents</button>}
    </div>

    {detail.items?.length > 0 && <section>
      <h3 className="mb-2 text-xs font-extrabold uppercase tracking-wide">Requested items</h3>
      <TableScroll minWidth={600}><table className="w-full text-left text-xs">
        <thead className="border-b border-subtle text-[10px] uppercase"><tr>{['Item', 'Description', 'Quantity', 'Unit', 'Estimated unit cost'].map((head) => <th key={head} className="px-3 py-2">{head}</th>)}</tr></thead>
        <tbody className="divide-y divide-subtle">{detail.items.map((item, index) => <tr key={`${item.itemName}-${index}`}>
          <td className="px-3 py-2 font-semibold">{item.itemName}</td><td className="px-3 py-2">{item.description || '—'}</td>
          <td className="px-3 py-2">{item.quantity}</td><td className="px-3 py-2">{item.unit}</td><td className="px-3 py-2">{currency(item.estimatedUnitCost)}</td>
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
    {detailKind === 'petty' && !sourceDocuments.length && <p role="status" className="rounded-lg border border-brand bg-white p-3 text-xs text-black">
      No original requisition files were attached to this instruction.
    </p>}
    {paymentDocuments.length > 0 && <section>
      <h3 className="mb-2 text-xs font-extrabold uppercase tracking-wide">Supporting documents and payment proof</h3>
      <ul className="space-y-2">
        {paymentDocuments.map((file) => <FileLink key={`payment-${file.id}`} file={file}
          busy={loadingDocumentId === `payment-${file.id}`} onView={openDocumentPreview} onDownload={downloadFile} />)}
      </ul>
    </section>}

    {detailKind === 'finance' && <section className="space-y-3 rounded-xl border border-brand bg-white p-4">
      <h3 className="text-sm font-extrabold">Finance review</h3>
      {['Pending Finance Review', 'Returned for Clarification'].includes(detail.status) ? <>
        <label className="block text-xs font-bold">Decision note (required for rejection or clarification)
          <textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={3} className="field mt-1 w-full bg-white" maxLength={3000} />
        </label>
        <div className="flex flex-wrap gap-2">
          <button disabled={busy} type="button" onClick={() => runAction('Finance Approved', () => portalApi.decideFinancePaymentRequest(detail.id, { decision: 'Approved', reason }))} className={primaryButtonClass()}>Approve</button>
          <button disabled={busy || !reason.trim()} type="button" onClick={() => runAction('Finance Rejected', () => portalApi.decideFinancePaymentRequest(detail.id, { decision: 'Rejected', reason }))} className={secondaryButtonClass()}>Reject</button>
          <button disabled={busy || !reason.trim()} type="button" onClick={() => runAction('Returned for Clarification', () => portalApi.decideFinancePaymentRequest(detail.id, { decision: 'Returned for Clarification', reason }))} className={secondaryButtonClass()}>Return for clarification</button>
        </div>
      </> : <p className="text-xs text-black">Finance decision: {detail.financeDecision || detail.status}. {detail.financeReason}</p>}
      {detail.status === 'Finance Approved' && <>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-bold">Payment method
            <select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value)} className="field mt-1 w-full bg-white">
              <option>Petty Cash</option><option disabled>Bank transfer (not enabled)</option>
            </select>
          </label>
          <label className="text-xs font-bold">Assign Petty Cash officer
            <select value={assignedUserId} onChange={(event) => setAssignedUserId(event.target.value)} className="field mt-1 w-full bg-white">
              <option value="">Select an active officer</option>
              {pettyCashUsers.map((officer) => <option key={officer.id} value={officer.id}>{officer.name}</option>)}
            </select>
          </label>
          <div className="flex flex-wrap items-end gap-2">
            <button disabled={busy} type="button" onClick={() => runAction('', () => portalApi.setPaymentMethod(detail.id, { method: paymentMethod }))} className={secondaryButtonClass()}>Save method</button>
            <button disabled={busy || detail.paymentMethod !== 'Petty Cash' || !assignedUserId} type="button" onClick={() => runAction('Pending Petty Cash Acceptance', () => portalApi.forwardPaymentToPettyCash(detail.id, assignedUserId))} className={primaryButtonClass()}>Forward to Petty Cash</button>
          </div>
        </div>
        <p className="text-[11px] text-black">Approval does not mark the request as paid. Petty Cash must accept, disburse, and save proof before completion.</p>
      </>}
    </section>}

    {detailKind === 'hod-requisition' && ['Forwarded to Head of Department', 'Pending HOD Review'].includes(detail.status) && <section className="space-y-3 rounded-xl border border-brand bg-white p-4">
      <h3 className="text-sm font-extrabold">Head of Department decision</h3>
      <label className="block text-xs font-bold">Decision note
        <textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={3} className="field mt-1 w-full bg-white" maxLength={2000} />
      </label>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="text-xs font-bold">Payment amount (required for Finance)
          <input type="number" min="0.01" step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} className="field mt-1 w-full bg-white" />
        </label>
        <label className="text-xs font-bold">Currency
          <input value={currencyCode} onChange={(event) => setCurrencyCode(event.target.value.toUpperCase())} maxLength={10} className="field mt-1 w-full bg-white" />
        </label>
        <label className="text-xs font-bold">Payee / recipient
          <input value={recipient} onChange={(event) => setRecipient(event.target.value)} maxLength={190} className="field mt-1 w-full bg-white" />
        </label>
      </div>
      <label className="block text-xs font-bold">Payment purpose
        <textarea value={purpose} onChange={(event) => setPurpose(event.target.value)} rows={2} className="field mt-1 w-full bg-white" maxLength={5000} />
      </label>
      <div className="flex flex-wrap gap-2">
        <button disabled={busy} type="button" onClick={() => runAction('', () => portalApi.decideHodRequest(detail.id, { decision: 'Approve', destination: 'Procurement', reason }))} className={primaryButtonClass()}>Approve to Procurement</button>
        <button disabled={busy || !amount || !recipient.trim() || !purpose.trim()} type="button" onClick={() => runAction('', () => portalApi.decideHodRequest(detail.id, { decision: 'Approve', destination: 'Finance', reason, amount, currency: currencyCode, recipientName: recipient, purpose }))} className={primaryButtonClass()}>Approve to Finance</button>
        <button disabled={busy || !reason.trim()} type="button" onClick={() => runAction('', () => portalApi.decideHodRequest(detail.id, { decision: 'Reject', reason }))} className={secondaryButtonClass()}>Reject</button>
        <button disabled={busy || !reason.trim()} type="button" onClick={() => runAction('', () => portalApi.decideHodRequest(detail.id, { decision: 'Return', reason }))} className={secondaryButtonClass()}>Return for clarification</button>
      </div>
    </section>}

    {detailKind === 'hod-payment' && detail.status === 'Returned for Clarification' && <section className="space-y-3 rounded-xl border border-brand bg-white p-4">
      <h3 className="text-sm font-extrabold">Update and resubmit to Finance</h3>
      <p className="text-xs text-black">{detail.financeReason || 'Finance requested clarification before continuing.'}</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="text-xs font-bold">Payment amount
          <input type="number" min="0.01" step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} className="field mt-1 w-full bg-white" />
        </label>
        <label className="text-xs font-bold">Currency
          <input value={currencyCode} onChange={(event) => setCurrencyCode(event.target.value.toUpperCase())} maxLength={10} className="field mt-1 w-full bg-white" />
        </label>
        <label className="text-xs font-bold">Payee / recipient
          <input value={recipient} onChange={(event) => setRecipient(event.target.value)} maxLength={190} className="field mt-1 w-full bg-white" />
        </label>
      </div>
      <label className="block text-xs font-bold">Purpose
        <textarea value={purpose} onChange={(event) => setPurpose(event.target.value)} rows={2} className="field mt-1 w-full bg-white" maxLength={5000} />
      </label>
      <label className="block text-xs font-bold">Response to Finance
        <textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={2} className="field mt-1 w-full bg-white" maxLength={2000} />
      </label>
      <button disabled={busy || !amount || !recipient.trim() || !purpose.trim()} type="button" onClick={() => runAction('Pending Finance Review', () => portalApi.resubmitHodPaymentRequest(detail.id, { amount, currency: currencyCode, recipientName: recipient, purpose, comments: reason }))} className={primaryButtonClass()}>Resubmit to Finance</button>
    </section>}

    {detailKind === 'petty' && <section className="space-y-3 rounded-xl border border-brand bg-white p-4">
      <h3 className="text-sm font-extrabold">Petty Cash action</h3>
      {detail.instructionStatus === 'Pending' && <div className="flex flex-wrap gap-2">
        <button disabled={busy} type="button" onClick={() => runAction('Accepted', () => portalApi.actOnPettyCashInstruction(detail.id, { action: 'Accept' }))} className={primaryButtonClass()}>Accept instruction</button>
        <button disabled={busy || !reason.trim()} type="button" onClick={() => runAction('Rejected', () => portalApi.actOnPettyCashInstruction(detail.id, { action: 'Reject', reason }))} className={secondaryButtonClass()}>Reject</button>
      </div>}
      {['Pending', 'Accepted'].includes(detail.instructionStatus) && <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-[220px] flex-1 text-xs font-bold">Message to Finance
          <textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={2} maxLength={3000} className="field mt-1 w-full bg-white" />
          <span className="mt-1 block font-normal">This message is saved in the Messages thread linked to {detail.instructionReference}.</span>
        </label>
        <button disabled={busy || !reason.trim()} type="button" onClick={() => runAction('Clarification Requested', () => portalApi.actOnPettyCashInstruction(detail.id, { action: 'Clarification', reason }))} className={secondaryButtonClass()}>Send clarification to Finance</button>
      </div>}
      {detail.instructionStatus === 'Accepted' && <button disabled={busy} type="button" onClick={() => runAction('In Progress', () => portalApi.actOnPettyCashInstruction(detail.id, { action: 'Start Payment' }))} className={primaryButtonClass()}>Start payment</button>}
      {['In Progress', 'Partially Paid'].includes(detail.instructionStatus) && remaining > 0 && <form className="space-y-3 border-t border-brand pt-4" onSubmit={async (event) => {
        event.preventDefault();
        if (!proof) { setError('Attach the proof of payment before confirming.'); return; }
        await runAction('', async () => {
          const proofData = await filePayload(proof);
          await portalApi.recordPettyCashPayment(detail.id, {
            amount, paymentDate, paymentReference, recipientName, remarks,
            proof: proofData, idempotencyKey: submissionKey.current
          });
          submissionKey.current = idempotencyKey();
          setProof(null); setPaymentReference(''); setRemarks('');
        });
      }}>
        <h4 className="text-xs font-extrabold uppercase tracking-wide">Record actual disbursement</h4>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="text-xs font-bold">Amount paid
            <input required type="number" min="0.01" max={remaining} step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} className="field mt-1 w-full bg-white" />
          </label>
          <label className="text-xs font-bold">Payment date
            <input required type="date" value={paymentDate} onChange={(event) => setPaymentDate(event.target.value)} className="field mt-1 w-full bg-white" />
          </label>
          <label className="text-xs font-bold">Payment reference
            <input value={paymentReference} onChange={(event) => setPaymentReference(event.target.value)} maxLength={120} className="field mt-1 w-full bg-white" />
          </label>
          <label className="text-xs font-bold">Recipient
            <input value={recipient} onChange={(event) => setRecipient(event.target.value)} maxLength={190} className="field mt-1 w-full bg-white" />
          </label>
        </div>
        <label className="block text-xs font-bold">Remarks
          <textarea value={remarks} onChange={(event) => setRemarks(event.target.value)} rows={2} className="field mt-1 w-full bg-white" maxLength={3000} />
        </label>
        <label className="block text-xs font-bold">Proof of payment (required, maximum 5 MB)
          <input required type="file" accept=".pdf,.txt,.csv,.doc,.docx,.xls,.xlsx,.png,.jpg,.jpeg,.webp" onChange={(event) => setProof(event.target.files?.[0] || null)} className="field mt-1 w-full bg-white" />
        </label>
        <button disabled={busy} type="submit" className={primaryButtonClass()}>Confirm actual payment</button>
      </form>}
      <p className="text-[11px] text-black">Partial disbursements are recorded separately. Completion occurs only when the full authorized amount has been paid and proof is saved.</p>
    </section>}

    {(detail.payments || []).length > 0 && <section>
      <h3 className="mb-2 text-xs font-extrabold uppercase tracking-wide">Payment history</h3>
      <TableScroll minWidth={700}><table className="w-full text-left text-xs">
        <thead className="border-b border-subtle text-[10px] uppercase"><tr>{['Date', 'Reference', 'Recipient', 'Amount', 'Recorded by'].map((head) => <th key={head} className="px-3 py-2">{head}</th>)}</tr></thead>
        <tbody className="divide-y divide-subtle">{detail.payments.map((payment) => <tr key={payment.id}>
          <td className="px-3 py-2">{dateLabel(payment.paymentDate || payment.createdAt)}</td><td className="px-3 py-2">{payment.paymentReference}</td>
          <td className="px-3 py-2">{payment.recipientName}</td><td className="px-3 py-2">{currency(payment.amount, detail.currency || 'RWF')}</td><td className="px-3 py-2">{payment.paidByName || payment.paidBy}</td>
        </tr>)}</tbody>
      </table></TableScroll>
    </section>}
    {(detail.history || []).length > 0 && <section>
      <h3 className="mb-2 text-xs font-extrabold uppercase tracking-wide">Transaction history</h3>
      <ol className="space-y-2">{detail.history.map((entry) => <li key={entry.id} className="rounded-lg border border-brand bg-white p-3">
        <div className="flex flex-wrap justify-between gap-2 text-xs"><strong>{entry.action}</strong><time>{dateLabel(entry.createdAt)}</time></div>
        <p className="mt-1 text-xs text-black">{entry.userName || 'System'}{entry.comments ? ` · ${entry.comments}` : ''}</p>
        {entry.previousStatus && <p className="mt-1 text-[10px] text-black">{entry.previousStatus} → {entry.newStatus}</p>}
      </li>)}</ol>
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
