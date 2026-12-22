import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, FileCheck2, FileText, Send } from 'lucide-react';
import Modal from '../ui/Modal.jsx';
import PrintButton from '../ui/PrintButton.jsx';
import PrintHeader from '../ui/PrintHeader.jsx';
import DownloadButton from '../ui/DownloadButton.jsx';
import {
  EmptyState, ErrorState, KeyValue, LoadingState, TableScroll,
  primaryButtonClass, secondaryButtonClass
} from './PortalUi.jsx';
import { dateLabel, dateTimeLabel } from '../../utils/format.js';
import { requestTypeLabel } from '../../utils/requestType.js';
import { normalizeStatus } from '../../utils/status.js';
import { requisitionDisplayReference } from '../../utils/requisitionDisplay.js';
import { PROCUREMENT_PROCESSING_PAGE, RECEIVED_REQUESTS_PAGE } from '../../utils/access.js';

function hasValue(value) {
  return value !== null && value !== undefined && String(value).trim() !== '';
}

function Section({ title, icon: Icon, children, id }) {
  return <section id={id} className="official-section">
    <header className="official-section-header">
      {Icon && <Icon size={15} className="text-black" />}
      <h2 className="official-section-title">{title}</h2>
    </header>
    <div className="official-section-body">{children}</div>
  </section>;
}

export default function ProcurementDocumentView({ id, portalApi, navigate, query = {} }) {
  const [request, setRequest] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [sendOpen, setSendOpen] = useState(false);
  const [financeComment, setFinanceComment] = useState('');
  const [sendError, setSendError] = useState('');

  // A completed request is closed. Procurement must not be able to reopen it by
  // sending a new response form or continuing into the RFQ workflow.
  // A request is closed once procurement finished it or Finance / Petty Cash paid it.
  const requestCompleted = ['Completed', 'Payment Completed'].includes(normalizeStatus(request?.status));

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const response = await portalApi.getReceivedRequest(id);
      setRequest(response.requisition);
    } catch (exception) {
      setError(exception.message || 'The document could not be opened.');
    } finally {
      setLoading(false);
    }
  }, [portalApi, id]);

  useEffect(() => { load(); }, [load]);

  function back() {
    const next = { ...query };
    delete next.view;
    delete next.request;
    navigate(RECEIVED_REQUESTS_PAGE, next);
  }

  function continueProcessing() {
    if (requestCompleted) return;
    navigate(PROCUREMENT_PROCESSING_PAGE, { request: id, tab: 'rfqs' });
  }

  function openSendModal() {
    if (requestCompleted) return;
    setFinanceComment('');
    setSendError('');
    setSendOpen(true);
  }

  async function sendToFinance(event) {
    event.preventDefault();
    if (requestCompleted) return;
    setBusy(true); setSendError(''); setNotice('');
    try {
      // Finance fixes the amount when it chooses the payment method.
      const result = await portalApi.sendReceivedRequestToFinance(id, {
        comments: financeComment.trim()
      });
      setNotice(result.message || 'Request sent to Finance.');
      setSendOpen(false);
      await load();
    } catch (exception) {
      setSendError(exception.message || 'The request could not be sent to Finance.');
    } finally { setBusy(false); }
  }

  if (loading && !request) return <LoadingState label="Opening request document…" />;
  if (error || !request) return <>
    <ErrorState message={error} onRetry={load} />
    <button type="button" onClick={back} className={primaryButtonClass()}>
      <ArrowLeft size={14} />Back to Received Requests
    </button>
  </>;

  const items = request.items || [];
  const displayReference = requisitionDisplayReference(request);
  const title = hasValue(request.title) ? request.title : `Request ${displayReference}`;
  return <div className="space-y-5">
    <PrintHeader
      title={title}
      reference={displayReference}
      dates={`Requested ${dateTimeLabel(request.submittedAt || request.createdAt)} · Forwarded ${dateTimeLabel(request.forwardedAt)}`}
    />

    <div className="no-print flex flex-wrap items-center justify-between gap-3 border border-brand bg-white px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={back}
          className="inline-flex items-center gap-1.5 text-[11px] font-bold text-black hover:underline">
          <ArrowLeft size={14} />Back to Received Requests
        </button>
        <DownloadButton type="requisition" id={id} format="pdf" label="Download PDF" />
        <DownloadButton type="requisition" id={id} format="xlsx" label="Download Excel" />
        <PrintButton label="Print Document" />
        <button type="button" onClick={openSendModal} disabled={busy || requestCompleted}
          title={requestCompleted ? 'This request is completed.' : undefined}
          className={secondaryButtonClass('disabled:opacity-50 disabled:cursor-not-allowed')}>
          <Send size={14} />Send to Finance
        </button>
      </div>
      <button type="button" onClick={continueProcessing} disabled={requestCompleted}
        title={requestCompleted ? 'This request is completed.' : undefined}
        className={primaryButtonClass('disabled:opacity-50 disabled:cursor-not-allowed')}>
        <FileCheck2 size={14} />Continue Procurement Processing
      </button>
    </div>

    {notice && <p role="status" className="no-print border border-brand bg-white px-3 py-2 text-xs font-semibold text-black">{notice}</p>}

    {/* Plain label/value layout: no document header, colours or backgrounds. */}
    <div className="space-y-8 border border-brand bg-white p-5">
      <div className="grid gap-8 lg:grid-cols-2">
        <section>
          <h3 className="mb-3 text-xs font-extrabold uppercase tracking-wide">Request details</h3>
          <dl className="grid gap-5 sm:grid-cols-2">
            <KeyValue label="Request reference">{displayReference}</KeyValue>
            <KeyValue label="Document title">{hasValue(request.title) ? request.title : '—'}</KeyValue>
            <KeyValue label="Requesting department">{request.department || '—'}</KeyValue>
            <KeyValue label="Request Type">{requestTypeLabel(request.requestType)}</KeyValue>
            <KeyValue label="Requester name">{request.requester || request.requesterName || '—'}</KeyValue>
            <KeyValue label="Requested At">{dateTimeLabel(request.submittedAt || request.createdAt)}</KeyValue>
            <KeyValue label="Location where items are needed">{request.location || '—'}</KeyValue>
            {hasValue(request.requiredBy) && <KeyValue label="Required by">{dateLabel(request.requiredBy)}</KeyValue>}
          </dl>
        </section>
        <section>
          <h3 className="mb-3 text-xs font-extrabold uppercase tracking-wide">Approval and routing details</h3>
          <dl className="grid gap-5 sm:grid-cols-2">
            <KeyValue label="Current status">{request.status || '—'}</KeyValue>
            <KeyValue label="Send to">{request.requestedDestination || request.routingDestination || request.hodDestination || '—'}</KeyValue>
            <KeyValue label="Supervisor name">{request.supervisorName || request.forwardedByName || '—'}</KeyValue>
            <KeyValue label="Supervisor decision">{request.supervisorDecision || '—'}</KeyValue>
            <KeyValue label="Supervisor department">{request.supervisorDepartment || request.department || '—'}</KeyValue>
            {hasValue(request.hodName) && <KeyValue label="Head of Department">{request.hodName}</KeyValue>}
            <KeyValue label="Forwarded to Procurement">{dateTimeLabel(request.forwardedAt)}</KeyValue>
            <KeyValue label="Forwarded by">{request.forwardedByName || request.supervisorName || '—'}</KeyValue>
          </dl>
        </section>
      </div>

      <section>
        <h3 className="mb-3 text-xs font-extrabold uppercase tracking-wide">Requested items</h3>
        {items.length ? <TableScroll minWidth={700}>
          <table className="w-full border-collapse border border-brand text-left text-xs">
            <thead className="text-[10px] uppercase">
              <tr>{['#', 'Item', 'Description', 'Quantity', 'Unit', 'Remarks'].map((heading) =>
                <th key={heading} className="border border-brand px-3 py-2 font-extrabold">{heading}</th>)}</tr>
            </thead>
            <tbody>
              {items.map((item, index) => <tr key={item.id || index}>
                <td className="border border-brand px-3 py-2">{index + 1}</td>
                <td className="border border-brand px-3 py-2 font-bold">{item.itemName || '—'}</td>
                <td className="border border-brand px-3 py-2">{item.description || '—'}</td>
                <td className="border border-brand px-3 py-2">{item.quantity ?? '—'}</td>
                <td className="border border-brand px-3 py-2">{item.unit || 'unit'}</td>
                <td className="border border-brand px-3 py-2">{item.remarks || '—'}</td>
              </tr>)}
            </tbody>
          </table>
        </TableScroll> : <EmptyState title="No items recorded" />}
      </section>

      <section>
        <h3 className="mb-3 text-xs font-extrabold uppercase tracking-wide">Notes and approval</h3>
        <dl className="grid gap-5 sm:grid-cols-2">
          <KeyValue label="Purpose of the request" className="sm:col-span-2">{hasValue(request.justification) ? request.justification : '—'}</KeyValue>
          {hasValue(request.supervisorNotes) && <KeyValue label="Supervisor comments" className="sm:col-span-2">{request.supervisorNotes}</KeyValue>}
          {hasValue(request.informationResponse) && <KeyValue label="Requester response to information request" className="sm:col-span-2">{request.informationResponse}</KeyValue>}
          {request.supervisorDecision === 'Approved' && <KeyValue label="Approved by signature">
            {request.supervisorSignature
              ? <img src={request.supervisorSignature} alt="Approved by signature" className="max-h-16 max-w-full object-contain" />
              : 'Digitally approved — no signature image was uploaded.'}
          </KeyValue>}
        </dl>
      </section>
    </div>

    {sendOpen && <Modal title="Send request to Finance" size="lg" onClose={() => !busy && setSendOpen(false)}>
      <form onSubmit={sendToFinance} className="space-y-5">
        {sendError && <p role="alert" className="rounded-lg border border-brand bg-white px-3 py-2 text-xs text-black">{sendError}</p>}
        <p className="text-xs text-black">
          Finance will receive {displayReference} in its Payment Requests queue, review it and choose the payment method.
        </p>
        <Section title={`Requested items (${items.length})`} icon={FileText}>
          {items.length ? <TableScroll minWidth={700}>
            <table className="w-full text-left text-xs">
              <thead className="text-[10px] uppercase text-black">
                <tr>
                  {['Item', 'Quantity'].map((heading) =>
                    <th key={heading} className="whitespace-nowrap border-b border-subtle px-3 py-2.5 font-extrabold">{heading}</th>)}
                </tr>
              </thead>
              <tbody className="divide-y divide-subtle">
                {items.map((item) => <tr key={item.id}>
                  <td className="px-3 py-3 font-bold text-black">{item.itemName || '—'}</td>
                  <td className="whitespace-nowrap px-3 py-3">{item.quantity ?? '—'} {item.unit || 'unit'}</td>
                </tr>)}
              </tbody>
            </table>
          </TableScroll> : <EmptyState title="No items recorded" />}
        </Section>
        <label className="block text-xs font-bold">
          Comment to Finance (optional)
          <textarea rows="3" maxLength={3000} value={financeComment} onChange={(event) => setFinanceComment(event.target.value)}
            placeholder="Add a short note for the Finance officer, for example the supplier or quotation to pay."
            className="field h-auto py-2" />
        </label>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" disabled={busy} onClick={() => setSendOpen(false)} className={secondaryButtonClass('disabled:opacity-50')}>
            Cancel
          </button>
          <button type="submit" disabled={busy} className={primaryButtonClass('disabled:opacity-50')}>
            <Send size={14} />{busy ? 'Sending…' : 'Send to Finance'}
          </button>
        </div>
      </form>
    </Modal>}

  </div>;
}
