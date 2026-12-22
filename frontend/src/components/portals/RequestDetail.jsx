import { useEffect, useState } from 'react';
import { FileText, Info, MessageSquare, Pencil, Send } from 'lucide-react';
import Modal from '../ui/Modal.jsx';
import MaterialRequestDocument from '../documents/MaterialRequestDocument.jsx';
import StatusBadge from '../ui/StatusBadge.jsx';
import DownloadButton from '../ui/DownloadButton.jsx';
import PrintButton from '../ui/PrintButton.jsx';
import PrintHeader from '../ui/PrintHeader.jsx';
import {
  AttachmentPicker, KeyValue,
  PageHeader, PortalBadge, TableScroll, primaryButtonClass, secondaryButtonClass
} from './PortalUi.jsx';
import { dateTimeLabel } from '../../utils/format.js';
import { requestTypeLabel, normalizeRequestType } from '../../utils/requestType.js';
import { requisitionDisplayReference } from '../../utils/requisitionDisplay.js';
import { filesToAttachments } from '../../utils/attachments.js';
import { rolesForUser } from '../../utils/access.js';
import {
  isDraft, isInformationRequired, isPendingApproval, isReturnedByHod
} from '../../utils/status.js';
import { canEditRequisition, isHodApproved } from '../../utils/requisitionEdit.js';

function formatEditValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  if (Array.isArray(value)) {
    if (!value.length) return 'None';
    return `${value.length} item${value.length === 1 ? '' : 's'}: ${value.map((item) => item.itemName).filter(Boolean).join(', ')}`;
  }
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function DetailSection({ title, children }) {
  return <section className="rounded-xl border border-gray-300 bg-white">
    <header className="border-b border-subtle px-4 py-3 text-xs font-bold">{title}</header>
    <div className="p-4">{children}</div>
  </section>;
}

export default function RequestDetail({
  requisition, portal = 'requester', issuanceReference = '', onClose, portalApi, onMessage, onChanged, onEdit, user = null
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reason, setReason] = useState('');
  const [response, setResponse] = useState('');
  const [files, setFiles] = useState([]);
  const [pendingDecision, setPendingDecision] = useState('');
  const [showOfficial, setShowOfficial] = useState(false);
  const [routingComments, setRoutingComments] = useState('');
  const [confirmForwardDestination, setConfirmForwardDestination] = useState('');
  const [clarificationResponse, setClarificationResponse] = useState('');
  const [shortfallNote, setShortfallNote] = useState('');
  const [submitDestination, setSubmitDestination] = useState('');
  const [correctionRequestType, setCorrectionRequestType] = useState('');

  useEffect(() => {
    setRoutingComments('');
    setConfirmForwardDestination('');
    setClarificationResponse('');
    setShortfallNote('');
    setCorrectionRequestType('');
    setSubmitDestination(requisition?.requestedDestination
      || (['Stock Keeper', 'Head of Department'].includes(requisition?.routingDestination) ? requisition.routingDestination : ''));
  }, [requisition?.id]);

  if (!requisition) return null;
  const isSupervisor = portal === 'supervisor';
  const canChooseDestination = rolesForUser(user).includes('supervisor');
  const status = requisition.status;
  const needsResponse = isInformationRequired(status) || isReturnedByHod(status);
  const requestedAt = requisition.submittedAt || requisition.createdAt;
  const displayReference = requisitionDisplayReference(requisition);
  const otherUserId = isSupervisor ? requisition.requesterId : requisition.supervisorId;
  // A Supervisor may be the requester of their own request (the Requester role
  // was merged into Supervisor), so never offer to message yourself.
  const canMessageOther = otherUserId != null && Number(otherUserId) !== Number(user?.id);
  const items = requisition.items || [];
  const routingStock = requisition.routingStock || [];
  const stockVerifications = requisition.stockVerifications || [];
  const latestVerification = stockVerifications[0] || null;
  const awaitingClarification = latestVerification?.outcome === 'Clarification Requested'
    && !latestVerification?.supervisorResponse;
  const canForwardShortfall = ['Partially Available', 'Not Available'].includes(latestVerification?.outcome)
    && status !== 'Pending HOD Review';
  const stockkeeperResponses = (requisition.activity || [])
    .filter((entry) => ['stock_request_accepted', 'stock_request_rejected'].includes(entry.action));
  const stockIssuances = (requisition.activity || [])
    .filter((entry) => entry.action === 'stock_issued');
  const requisitionEdits = (requisition.activity || [])
    .filter((entry) => entry.action === 'requisition_edited');

  async function run(handler, successMessage) {
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await handler();
      setFiles([]); setReason(''); setResponse(''); setPendingDecision('');
      setNotice(result?.message || successMessage);
      await onChanged?.();
    } catch (exception) {
      setError(exception.message || 'The action could not be completed.');
    } finally {
      setBusy(false);
    }
  }

  async function confirmDecision() {
    if (!pendingDecision) return;
    if (!reason.trim()) {
      setError('A reason is required when requesting information.');
      return;
    }
    await run(
      () => portalApi.decideRequest(requisition.id, {
        decision: pendingDecision,
        reason: reason.trim()
      }),
      'Clarification request sent.'
    );
  }

  async function confirmForward() {
    if (!confirmForwardDestination) return;
    const destination = confirmForwardDestination;
    setBusy(true); setError(''); setNotice('');
    try {
      await portalApi.routeRequest(requisition.id, { destination, comments: routingComments.trim() });
      setConfirmForwardDestination('');
      setRoutingComments('');
      await onChanged?.();
    } catch (exception) {
      setError(exception.message || 'The action could not be completed.');
      try { await onChanged?.(); } catch { /* keep the original failure visible */ }
    } finally {
      setBusy(false);
    }
  }

  async function respondToClarification() {
    if (!clarificationResponse.trim() || !latestVerification) return;
    await run(
      () => portalApi.respondToStockVerification(requisition.id, latestVerification.id, {
        response: clarificationResponse.trim()
      }),
      'Clarification sent to the Stock Keeper.'
    );
    setClarificationResponse('');
  }

  async function forwardShortfall() {
    await run(
      () => portalApi.forwardStockShortfall(requisition.id, { comments: shortfallNote.trim() }),
      'Shortfall forwarded to the Head of Department.'
    );
    setShortfallNote('');
  }

  return <Modal title={`Request · ${displayReference}`} size="xl" onClose={onClose}>
    <PrintHeader
      title={requisition.title || displayReference}
      reference={displayReference}
      dates={`Requested ${dateTimeLabel(requestedAt)}`}
    />
    <PageHeader
      eyebrow={requisition.department || 'Department'}
      title={requisition.title || displayReference}
      description={requisition.justification || 'No justification supplied.'}
      actions={<div className="flex flex-wrap items-center gap-2">
        <StatusBadge value={status} />
        {isSupervisor && <PortalBadge tone="slate">Supervisor routing only</PortalBadge>}
        <button type="button" onClick={() => setShowOfficial(true)} className={secondaryButtonClass()}>
          <FileText size={14} />Official form
        </button>
        {onEdit && canEditRequisition(requisition, user) && <button type="button" onClick={onEdit} className={secondaryButtonClass()}>
          <Pencil size={14} />{isDraft(status) ? 'Edit official form' : 'Correct request'}
        </button>}
        <PrintButton label="Print Request" />
        <DownloadButton type="requisition" id={requisition.id} format="pdf" label="Download PDF" />
        <DownloadButton type="requisition" id={requisition.id} format="xlsx" label="Download Excel" />
      </div>}
    />

    {(error || notice) && <div className="mb-4 space-y-2">
      {error && <p role="alert" className="rounded-lg bg-white px-3 py-2 text-xs text-black">{error}</p>}
      {notice && <p className="rounded-lg bg-white px-3 py-2 text-xs text-black">{notice}</p>}
    </div>}

    {isHodApproved(requisition) && <div className="mb-4 flex items-start gap-2 rounded-lg border border-brand bg-white p-3 text-xs leading-5 text-black">
      <Info size={14} className="mt-0.5 shrink-0" />
      <span>The Head of Department has approved this request. It is permanently locked against edits; the reference and approval history remain unchanged.</span>
    </div>}

    <div className="grid gap-4 lg:grid-cols-2">
      <DetailSection title="Request details">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-4">
          <KeyValue label="Reference">{displayReference}</KeyValue>
          <KeyValue label="Requester">{requisition.requester || '—'}</KeyValue>
          <KeyValue label="Department">{requisition.department || '—'}</KeyValue>
          <KeyValue label="Request Type">{requestTypeLabel(requisition.requestType)}</KeyValue>
          <KeyValue label="Location">{requisition.location || '—'}</KeyValue>
          <KeyValue label="Destination">{requisition.requestedDestination || requisition.routingDestination || '—'}</KeyValue>
          <KeyValue label="Requested At">{dateTimeLabel(requestedAt)}</KeyValue>
          <KeyValue label="Supervisor">{requisition.supervisorName || '—'}</KeyValue>
          <KeyValue label="Revision">{Number(requisition.revision) || 0}</KeyValue>
          <KeyValue label="Last revised">{requisition.lastEditedAt
            ? `${requisition.lastEditedByName || 'Requester'} · ${dateTimeLabel(requisition.lastEditedAt)}`
            : '—'}</KeyValue>
        </dl>
        {requisition.supervisorNotes && <p className="mt-4 rounded-lg bg-white p-3 text-xs leading-5 text-black">
          <strong>Supervisor note:</strong> {requisition.supervisorNotes}
        </p>}
        {requisition.informationResponse && <p className="mt-2 rounded-lg bg-white p-3 text-xs leading-5 text-black">
          <strong>Your response:</strong> {requisition.informationResponse}
        </p>}
        {canMessageOther && onMessage && <button type="button" onClick={() => onMessage(otherUserId, requisition.id)}
          className={`${secondaryButtonClass('mt-4')}`}>
          <MessageSquare size={14} />Message {isSupervisor ? 'Requester' : 'Supervisor'}
        </button>}
      </DetailSection>

      <DetailSection title={`Items (${items.length})`}>
        {items.length ? <TableScroll minWidth={460}>
          <table className="w-full text-left text-xs">
            <thead className="bg-white text-[10px] uppercase text-black">
              <tr><th className="px-2 py-2">Item</th><th className="px-2 py-2">Qty</th><th className="px-2 py-2">Remarks</th></tr>
            </thead>
            <tbody className="divide-y">
              {items.map((item) => <tr key={item.id}>
                <td className="px-2 py-2 font-bold">{item.itemName}{item.description && <div className="text-[10px] font-normal text-black">{item.description}</div>}</td>
                <td className="px-2 py-2">{item.quantity} {item.unit}</td>
                <td className="px-2 py-2 text-black">{item.remarks || '—'}</td>
              </tr>)}
            </tbody>
          </table>
        </TableScroll> : <p className="text-xs text-black">No items recorded.</p>}
      </DetailSection>
    </div>

    {requisitionEdits.length > 0 && <DetailSection title="Revision history">
      <div className="space-y-3">
        {requisitionEdits.map((entry) => <div key={entry.id} className="rounded-lg border border-gray-300 bg-white p-3 text-xs text-black">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <p className="font-bold">Revision {entry.details?.revision ?? '—'}</p>
            <p>{entry.actor || 'Requester'} · {dateTimeLabel(entry.createdAt) || '—'}</p>
          </div>
          {(entry.details?.fields || []).length > 0 ? <dl className="mt-3 grid gap-2 sm:grid-cols-2">
            {entry.details.fields.map((field, index) => <div key={`${field.field}-${index}`} className="rounded-md border border-gray-200 px-3 py-2">
              <dt className="font-bold">{field.label}</dt>
              <dd className="mt-1">From: {formatEditValue(field.old)}</dd>
              <dd>To: {formatEditValue(field.new)}</dd>
            </div>)}
          </dl> : <p className="mt-2">No field values changed in this revision.</p>}
        </div>)}
      </div>
    </DetailSection>}

    {!isSupervisor && (isDraft(status) || needsResponse) && <DetailSection title={isDraft(status) ? 'Submit this request' : 'Respond and resubmit'}>
      <div className="space-y-4">
        {needsResponse && <label className="block text-xs font-bold">
          {isReturnedByHod(status) ? 'Response to the Head of Department' : 'Response to your Supervisor'}
          <textarea rows="3" required value={response} onChange={(event) => setResponse(event.target.value)}
            placeholder="Explain how you addressed the requested information…" className="field h-auto py-2" />
        </label>}
        <AttachmentPicker files={files} onChange={setFiles} error={error && error.includes('attachment') ? error : ''} />
        {canChooseDestination && <fieldset>
          <legend className="text-xs font-bold">Send this request to *</legend>
          <p className="mt-1 text-[10px] font-normal leading-4 text-black">Choose one recipient. The request is delivered only to the selected portal.</p>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            {[
              { value: 'Stock Keeper', title: 'Send to Stock Keeper', description: 'Stock verification, acceptance and issuing only.' },
              { value: 'Head of Department', title: 'Send to Head of Department', description: 'HOD review and approval only.' }
            ].map((option) => <label key={option.value}
              className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition ${submitDestination === option.value
                ? 'border-brand bg-accent-tint ring-2 ring-brand' : 'border-gray-300 bg-white hover:border-brand'}`}>
              <input type="radio" name={`submit-destination-${requisition.id}`} value={option.value} required
                checked={submitDestination === option.value}
                onChange={() => setSubmitDestination(option.value)}
                className="mt-1 h-4 w-4 shrink-0" />
              <span className="min-w-0">
                <span className="block text-xs font-bold text-black">{option.title}</span>
                <span className="mt-1 block text-[10px] font-normal leading-4 text-black">{option.description}</span>
              </span>
            </label>)}
          </div>
        </fieldset>}
        {needsResponse && !normalizeRequestType(requisition.requestType) && <label className="block text-xs font-bold">
          Request Type (required correction)
          <select required value={correctionRequestType} onChange={(event) => setCorrectionRequestType(event.target.value)} className="field mt-1">
            <option value="">Select Goods or Service</option>
            <option value="GOODS">Goods</option>
            <option value="SERVICE">Service</option>
          </select>
          <span className="mt-1 block text-[10px] font-normal text-black">
            This older request has no classification. Goods goes to Procurement after approval; Service goes to Finance.
          </span>
        </label>}
        <button type="button"
          disabled={busy || (needsResponse && !response.trim()) || (canChooseDestination && !submitDestination)
            || (needsResponse && !normalizeRequestType(requisition.requestType) && !correctionRequestType)}
          onClick={() => run(async () => {
            const attachments = files.length ? await filesToAttachments(files) : undefined;
            const destination = canChooseDestination ? submitDestination : undefined;
            return isDraft(status)
              ? portalApi.submitRequesterRequest(requisition.id, { attachments, destination })
              : portalApi.resubmitRequesterRequest(requisition.id, {
                response: response.trim(), attachments, destination,
                requestType: correctionRequestType || undefined
              });
          }, isDraft(status) ? 'Request submitted to the selected recipient.' : 'Request resubmitted.')} className={primaryButtonClass()}>
          <Send size={14} />{busy ? 'Submitting…' : isDraft(status) ? 'Submit request' : 'Resubmit request'}
        </button>
        <p className="text-[10px] text-black">Attachments selected above are included when you submit or resubmit.</p>
      </div>
    </DetailSection>}

    {isSupervisor && isPendingApproval(status) && !requisition.routedAt
      && !requisition.routingDestination && <DetailSection title="Supervisor routing">
      <p className="mb-4 text-xs leading-5 text-black">
        Supervisors do not approve or reject requests. Send every request to the Stock Keeper for physical stock verification; the Stock Keeper will report what is actually available. Use the Head of Department for purchasing or payment needs.
      </p>
      {routingStock.length === 0 && <div className="mb-4 rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs leading-5 text-black">
        Stock availability could not be loaded for this request, but you can still send it to the Stock Keeper for physical verification.
      </div>}
      <label className="mb-4 block text-xs font-bold">
        Routing notes (optional)
        <textarea rows="2" value={routingComments} onChange={(event) => setRoutingComments(event.target.value)}
          placeholder="Add context for the next reviewer…" className="field mt-1.5 h-auto py-2" />
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy || normalizeRequestType(requisition.requestType) === 'SERVICE'}
          title={normalizeRequestType(requisition.requestType) === 'SERVICE' ? 'Service requests must go to the Head of Department.' : undefined}
          onClick={() => setConfirmForwardDestination('Stock Keeper')}
          className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs font-bold text-black hover:border-brand disabled:cursor-not-allowed disabled:opacity-50">
          <Send size={14} />Send to Stock Keeper
        </button>
        <button type="button" disabled={busy}
          onClick={() => setConfirmForwardDestination('Head of Department')}
          className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs font-bold text-black hover:border-brand disabled:cursor-not-allowed disabled:opacity-50">
          <Send size={14} />Send to Head of Department
        </button>
        <button type="button" disabled={busy} onClick={() => { setPendingDecision('Request Information'); setError(''); }}
          className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs font-bold text-black hover:border-brand disabled:opacity-50">
          <Info size={14} />Request clarification
        </button>
      </div>
      {pendingDecision === 'Request Information' && <div className="mt-4 space-y-3 rounded-lg border border-gray-300 bg-white p-3">
        <label className="block text-xs font-bold">
          Clarification required (required)
          <textarea rows="3" value={reason} onChange={(event) => setReason(event.target.value)}
            placeholder="Explain what information the requester must provide…" className="field mt-1.5 h-auto py-2" />
        </label>
        <button type="button" disabled={busy || !reason.trim()} onClick={confirmDecision} className={primaryButtonClass()}>
          <Info size={14} />{busy ? 'Sending…' : 'Send clarification request'}
        </button>
      </div>}
      {confirmForwardDestination && <div role="alertdialog" aria-labelledby="forward-request-confirmation"
        className="mt-4 rounded-lg border border-gray-300 bg-gray-50 p-4 text-black">
        <h3 id="forward-request-confirmation" className="text-sm font-bold text-black">Confirm routing</h3>
        <dl className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
          <div><dt className="font-bold">Request Reference</dt><dd>{displayReference}</dd></div>
          <div><dt className="font-bold">Requester Name</dt><dd>{requisition.requester || '—'}</dd></div>
          <div><dt className="font-bold">Department</dt><dd>{requisition.department || '—'}</dd></div>
          <div><dt className="font-bold">Selected Destination</dt>
            <dd>{confirmForwardDestination === 'Head of Department' ? 'Head of Department' : 'Stock Keeper'}</dd>
          </div>
        </dl>
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <button type="button" disabled={busy} onClick={() => setConfirmForwardDestination('')}
            className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs font-bold text-black hover:border-brand">
            Cancel
          </button>
          <button type="button" disabled={busy} onClick={confirmForward}
            className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs font-bold text-black hover:border-brand disabled:opacity-50">
            {busy ? 'Sending…' : `Confirm and send to ${confirmForwardDestination === 'Head of Department' ? 'Head of Department' : 'Stock Keeper'}`}
          </button>
        </div>
      </div>}
    </DetailSection>}

    {isSupervisor && stockVerifications.length > 0 && <DetailSection title="Stock Keeper verification">
      <div className="space-y-4">
        {stockVerifications.map((verification, index) => <div key={verification.id}
          className={`rounded-lg border p-3 text-xs text-black ${index === 0 ? 'border-strong bg-hover' : 'border-gray-300 bg-white'}`}>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="font-bold">{verification.outcome}{verification.round > 1 ? ` · Round ${verification.round}` : ''}</p>
              <p className="mt-1">{verification.verifiedByName || 'Stock Keeper'} · {dateTimeLabel(verification.verifiedAt) || '—'}</p>
            </div>
            <PortalBadge tone={verification.outcome === 'Fully Available' ? 'emerald'
              : verification.outcome === 'Not Available' ? 'red' : 'orange'}>
              {verification.outcome}
            </PortalBadge>
          </div>
          {verification.comments && <p className="mt-2"><strong>Stock Keeper comments:</strong> {verification.comments}</p>}
          {(verification.items || []).length > 0 && <TableScroll minWidth={640}>
            <table className="mt-3 w-full text-left text-xs">
              <thead className="bg-white text-[10px] uppercase text-black">
                <tr>{['Item', 'Requested', 'Available', 'Supplied', 'Unavailable', 'Unit', 'Location', 'Status'].map((heading) =>
                  <th key={heading} className="px-2 py-2">{heading}</th>)}</tr>
              </thead>
              <tbody className="divide-y">
                {verification.items.map((line) => <tr key={line.id}>
                  <td className="px-2 py-2 font-bold">{line.itemName}{line.comments && <span className="mt-1 block font-normal">{line.comments}</span>}</td>
                  <td className="px-2 py-2">{line.requestedQuantity}</td>
                  <td className="px-2 py-2">{line.availableQuantity}</td>
                  <td className="px-2 py-2">{line.suppliedQuantity}</td>
                  <td className="px-2 py-2">{line.unavailableQuantity}</td>
                  <td className="px-2 py-2">{line.unit}</td>
                  <td className="px-2 py-2">{line.stockLocation || '—'}</td>
                  <td className="px-2 py-2">{line.status}</td>
                </tr>)}
              </tbody>
            </table>
          </TableScroll>}
          {verification.supervisorResponse && <p className="mt-2 rounded-md border border-gray-200 px-3 py-2">
            <strong>Your clarification response:</strong> {verification.supervisorResponse}
            {verification.supervisorRespondedAt && <span className="mt-1 block text-[10px]">{dateTimeLabel(verification.supervisorRespondedAt)}</span>}
          </p>}
        </div>)}
      </div>
      {awaitingClarification && <div className="mt-4 space-y-3 rounded-lg border border-gray-300 bg-white p-3">
        <p className="font-bold">The Stock Keeper needs clarification before completing verification.</p>
        <label className="block text-xs font-bold">Your response
          <textarea rows="3" required value={clarificationResponse}
            onChange={(event) => setClarificationResponse(event.target.value)}
            placeholder="Answer the Stock Keeper's clarification request…" className="field mt-1.5 h-auto py-2" />
        </label>
        <button type="button" disabled={busy || !clarificationResponse.trim()} onClick={respondToClarification} className={primaryButtonClass()}>
          <MessageSquare size={14} />{busy ? 'Sending…' : 'Send clarification to Stock Keeper'}
        </button>
      </div>}
      {canForwardShortfall && <div className="mt-4 space-y-3 rounded-lg border border-gray-300 bg-white p-3">
        <p className="font-bold">Escalate the stock shortfall</p>
        <p className="text-xs leading-5 text-black">Available quantities stay with the Stock Keeper for issuance. Send the shortfall to the Head of Department for a purchasing or payment decision; nothing is approved or purchased automatically.</p>
        <label className="block text-xs font-bold">Note for the Head of Department (optional)
          <textarea rows="2" value={shortfallNote} onChange={(event) => setShortfallNote(event.target.value)}
            placeholder="Add context about the shortfall…" className="field mt-1.5 h-auto py-2" />
        </label>
        <button type="button" disabled={busy} onClick={forwardShortfall} className={primaryButtonClass()}>
          <Send size={14} />{busy ? 'Sending…' : 'Send shortfall to Head of Department'}
        </button>
      </div>}
    </DetailSection>}

    {isSupervisor && (requisition.routingDestination || requisition.routedAt || requisition.forwardedBySupervisor) &&
      <DetailSection title="Forwarding history">
        <dl className="grid gap-3 text-xs sm:grid-cols-2">
          <div><dt className="font-bold">Destination</dt>
            <dd>{requisition.routingDestination === 'Procurement' ? 'Procurement Office'
              : requisition.routingDestination || (requisition.forwardedBySupervisor ? 'Procurement Office' : '—')}</dd>
          </div>
          <div><dt className="font-bold">Forwarded by</dt><dd>{requisition.routedByName || requisition.forwardedByName || requisition.supervisorName || '—'}</dd></div>
          <div><dt className="font-bold">Date and time</dt><dd>{dateTimeLabel(requisition.routedAt || requisition.forwardedAt) || '—'}</dd></div>
          <div><dt className="font-bold">Status</dt><dd>{status}</dd></div>
          {requisition.routingComments && <div className="sm:col-span-2">
            <dt className="font-bold">Forwarding comments</dt><dd>{requisition.routingComments}</dd>
          </div>}
        </dl>
      </DetailSection>}

    {stockIssuances.length > 0 && <DetailSection title="Stock Issuance Details">
      <div className="space-y-3">
        {stockIssuances.map((entry) => {
          const details = entry.details || {};
          const reference = details.referenceNo || details.reference || 'Stock issue transaction';
          const lines = Array.isArray(details.lines) ? details.lines : [{
            itemName: details.itemName,
            itemDescription: details.itemDescription,
            quantity: details.quantity,
            unit: details.unit,
            sourceDepartment: details.sourceDepartment,
            sourceLocation: details.sourceLocation,
            remarks: details.remarks
          }];
          const selected = issuanceReference && reference === issuanceReference;
          return <div key={entry.id} className={`rounded-lg border p-3 text-xs text-black ${selected ? 'border-strong bg-hover' : 'border-gray-300 bg-white'}`}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <p className="font-bold">{selected ? 'Selected Issuance · ' : 'Issuance · '}{reference}</p>
                <p className="mt-1">{entry.actor || 'Stock Keeper'} · {dateTimeLabel(entry.createdAt) || '—'}</p>
              </div>
              <PortalBadge tone={details.completed ? 'emerald' : 'amber'}>
                {details.completed ? 'Fully issued' : 'Partial issuance'}
              </PortalBadge>
            </div>
            <div className="mt-3 space-y-2">
              {lines.map((line, index) => <div key={`${line.itemName || 'item'}-${index}`} className="rounded-md border border-gray-200 px-3 py-2">
                <p className="font-bold">{line.itemName || 'Issued item'} · {line.quantity ?? '—'} {line.unit || 'unit'}</p>
                {line.itemDescription && <p className="mt-1">{line.itemDescription}</p>}
                {(line.sourceDepartment || line.sourceLocation) && <p className="mt-1">
                  <strong>Issued from:</strong> {[line.sourceDepartment, line.sourceLocation].filter(Boolean).join(' / ')}
                </p>}
                {line.remarks && <p className="mt-1"><strong>Remarks:</strong> {line.remarks}</p>}
              </div>)}
            </div>
            {details.comments && <p className="mt-2"><strong>Issuance note:</strong> {details.comments}</p>}
          </div>;
        })}
      </div>
    </DetailSection>}

    {isSupervisor && stockkeeperResponses.length > 0 && <DetailSection title="Stock Keeper response">
      <div className="space-y-3">
        {stockkeeperResponses.map((entry) => <div key={entry.id} className="rounded-lg border border-gray-300 bg-white p-3 text-xs text-black">
          <p className="font-bold">{entry.action === 'stock_request_rejected' ? 'Request rejected' : 'Request accepted'}</p>
          <p className="mt-1">{entry.actor || 'Stock Keeper'} · {dateTimeLabel(entry.createdAt) || '—'}</p>
          {entry.details?.comments && <p className="mt-2"><strong>Comments:</strong> {entry.details.comments}</p>}
          {entry.details?.reason && <p className="mt-1"><strong>Reason:</strong> {entry.details.reason}</p>}
        </div>)}
      </div>
    </DetailSection>}

    {showOfficial && <Modal title="Official material request form" size="xl" onClose={() => setShowOfficial(false)}>
      <div className="no-print mb-4 flex flex-wrap justify-end gap-2">
        <PrintButton label="Print official form" />
        <DownloadButton type="requisition" id={requisition.id} format="pdf" label="Download PDF" />
      </div>
      <div className="max-h-[65vh] overflow-auto rounded-lg border border-brand bg-white p-3">
        <MaterialRequestDocument requisition={requisition} />
      </div>
    </Modal>}
  </Modal>;
}
