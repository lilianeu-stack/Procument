import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Copy, FileCheck2, FileText, Link2, RefreshCw, Send } from 'lucide-react';
import Modal from '../ui/Modal.jsx';
import SignatureUpload from '../ui/SignatureUpload.jsx';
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
import { limitPhoneInput, phoneInputProps } from '../../utils/phone.js';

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
  const [recipientEmail, setRecipientEmail] = useState('');
  const [recipientPhone, setRecipientPhone] = useState('');
  const [senderName, setSenderName] = useState('');
  const [senderSignature, setSenderSignature] = useState(null);
  const [senderNote, setSenderNote] = useState('');
  const [sendError, setSendError] = useState('');
  const [linksOpen, setLinksOpen] = useState(false);
  const [sentForms, setSentForms] = useState([]);
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkError, setLinkError] = useState('');
  const [copiedThreadId, setCopiedThreadId] = useState(null);

  // A completed request is closed. Procurement must not be able to reopen it by
  // sending a new response form or continuing into the RFQ workflow.
  const requestCompleted = normalizeStatus(request?.status) === 'Completed';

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

  const loadForms = useCallback(async () => {
    setLinkError('');
    if (!portalApi.getRequisitionForms) return;
    try {
      const forms = await portalApi.getRequisitionForms(id);
      setSentForms(forms.forms || []);
    } catch (exception) {
      setLinkError(exception.message || 'The response links could not be loaded.');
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
    setRecipientEmail('');
    setRecipientPhone('');
    setSenderName('');
    setSenderSignature(null);
    setSenderNote('');
    setSendError('');
    setSendOpen(true);
  }

  function openLinksModal() {
    setLinkError('');
    setCopiedThreadId(null);
    setLinksOpen(true);
    void loadForms();
  }

  async function copyResponseLink(form) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(form.responseUrl);
      } else {
        const input = document.createElement('textarea');
        input.value = form.responseUrl;
        input.setAttribute('readonly', '');
        input.style.position = 'fixed';
        input.style.opacity = '0';
        document.body.appendChild(input);
        input.select();
        document.execCommand('copy');
        input.remove();
      }
      setCopiedThreadId(form.id);
    } catch {
      setLinkError('Copy failed. Select the link in the box and copy it manually.');
    }
  }

  async function resendForm(threadId) {
    if (!window.confirm('Resend this response form to the original recipient with the current public link?')) return;
    setLinkBusy(true); setLinkError('');
    try {
      const result = await portalApi.resendRequisitionForm(id, threadId);
      setNotice(result.message || 'Response form resent.');
      await loadForms();
    } catch (exception) {
      setLinkError(exception.message || 'The response form could not be resent.');
    } finally { setLinkBusy(false); }
  }

  async function sendToAnotherUser(event) {
    event.preventDefault();
    if (requestCompleted) return;
    setBusy(true); setSendError(''); setNotice('');
    try {
      const result = await portalApi.sendRequisitionEmail(id, {
        to: recipientEmail,
        recipientPhone: recipientPhone.trim(),
        senderName: senderName.trim(),
        senderSignature,
        message: senderNote.trim()
      });
      setNotice(result.message || 'Request sent successfully.');
      setSendOpen(false);
      await load();
    } catch (exception) {
      setSendError(exception.message || 'The request could not be sent.');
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
        <PrintButton label="Print Document" />
        <button type="button" onClick={openSendModal} disabled={busy || requestCompleted}
          title={requestCompleted ? 'This request is completed.' : undefined}
          className={secondaryButtonClass('disabled:opacity-50 disabled:cursor-not-allowed')}>
          <Send size={14} />Send to another user (Peticash)
        </button>
        <button type="button" onClick={openLinksModal} disabled={busy} className={secondaryButtonClass('disabled:opacity-50')}>
          <Link2 size={14} />Response links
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

    {sendOpen && <Modal title="Send requested items to another user" size="lg" onClose={() => !busy && setSendOpen(false)}>
      <form onSubmit={sendToAnotherUser} className="space-y-5">
        {sendError && <p role="alert" className="rounded-lg border border-brand bg-white px-3 py-2 text-xs text-black">{sendError}</p>}
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-xs font-bold">
            Email address *
            <input type="email" required value={recipientEmail} onChange={(event) => setRecipientEmail(event.target.value)}
              placeholder="recipient@example.com" className="field" />
          </label>
          <label className="block text-xs font-bold">
            Phone number
            <input {...phoneInputProps} value={recipientPhone}
              onChange={(event) => setRecipientPhone(limitPhoneInput(event.target.value))}
              placeholder="Phone number" className="field" />
          </label>
        </div>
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

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-xs font-bold">
            Your name *
            <input required maxLength={150} value={senderName} onChange={(event) => setSenderName(event.target.value)}
              placeholder="Name of sender" className="field" />
          </label>
          <SignatureUpload
            label="Sender signature"
            value={senderSignature}
            onChange={setSenderSignature}
            disabled={busy}
          />
        </div>
        <label className="block text-xs font-bold">
          Message to recipient (optional)
          <textarea rows="3" maxLength={2000} value={senderNote} onChange={(event) => setSenderNote(event.target.value)}
            placeholder="Add a short note, for example: Please confirm the quantities and comment if anything needs changing."
            className="field h-auto py-2" />
        </label>

        <div className="rounded-lg border border-brand bg-white p-3 text-[11px] leading-5 text-black">
          The recipient will receive this as a table with quantities, your name, your signature and a private response link.
        </div>

        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" disabled={busy} onClick={() => setSendOpen(false)} className={secondaryButtonClass('disabled:opacity-50')}>
            Cancel
          </button>
          <button type="submit" disabled={busy || !recipientEmail.trim() || !senderName.trim() || !senderSignature} className={primaryButtonClass()}>
            <Send size={14} />{busy ? 'Sending…' : 'Send by email'}
          </button>
        </div>
      </form>
    </Modal>}

    {linksOpen && <Modal title="Response links" size="lg" onClose={() => !linkBusy && setLinksOpen(false)}>
      <div className="space-y-4">
        <p className="text-xs leading-5 text-black">
          Each link opens the requested items and response form on any phone, tablet or computer.
          The recipient does not need a staff account. Only one response can be submitted per form.
        </p>
        {linkError && <p role="alert" className="rounded-lg border border-brand bg-white px-3 py-2 text-xs font-semibold text-black">{linkError}</p>}
        {sentForms.length ? <ul className="space-y-3">
          {sentForms.map((form) => <li key={form.id} className="rounded-xl border border-brand bg-white p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-extrabold break-all text-black">{form.recipientEmail}</span>
              <span className="text-[10px] font-bold text-black">
                {form.responded ? `Submitted ${dateTimeLabel(form.responseSubmittedAt)}` : `Sent ${dateTimeLabel(form.createdAt)}`}
              </span>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <input readOnly value={form.responseUrl || ''} aria-label={`Response link for ${form.recipientEmail}`}
                onFocus={(event) => event.target.select()} className="field min-w-[220px] flex-1 text-[11px]" />
              <button type="button" disabled={!form.responseUrl} onClick={() => copyResponseLink(form)}
                className={secondaryButtonClass('disabled:opacity-50')}>
                <Copy size={13} />{copiedThreadId === form.id ? 'Copied' : 'Copy link'}
              </button>
              <button type="button" disabled={linkBusy} onClick={() => resendForm(form.id)}
                className={secondaryButtonClass('disabled:opacity-50')}>
                <RefreshCw size={13} />{linkBusy ? 'Sending…' : 'Resend email'}
              </button>
            </div>
          </li>)}
        </ul> : <EmptyState
          title="No response links yet"
          description="Use Send to another user to create a public response form."
        />}
      </div>
    </Modal>}
  </div>;
}
