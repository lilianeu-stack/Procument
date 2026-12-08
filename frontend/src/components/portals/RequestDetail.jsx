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
import { currency, dateTimeLabel } from '../../utils/format.js';
import { requisitionDisplayReference } from '../../utils/requisitionDisplay.js';
import { filesToAttachments } from '../../utils/attachments.js';
import {
  isDraft, isInformationRequired, isPendingApproval
} from '../../utils/status.js';

function DetailSection({ title, children }) {
  return <section className="rounded-xl border border-gray-300 bg-white">
    <header className="border-b border-subtle px-4 py-3 text-xs font-bold">{title}</header>
    <div className="p-4">{children}</div>
  </section>;
}

function routingProblemText(line) {
  const unit = line.unit || line.itemUnit || 'unit';
  if (line.status === 'Unmatched') {
    return `${line.itemName} is not matched to an inventory item, so availability cannot be verified.`;
  }
  if (line.status === 'Unit mismatch') {
    return `${line.itemName} is requested in ${line.unit || 'unit'}, but inventory records it in ${line.itemUnit || 'another unit'}.`;
  }
  return `${line.itemName} requires ${line.quantity} ${unit}, but only ${line.availableQuantity} ${unit} are available.`;
}

export default function RequestDetail({
  requisition, portal = 'requester', issuanceReference = '', onClose, portalApi, onMessage, onChanged, onEdit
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

  useEffect(() => {
    setRoutingComments('');
    setConfirmForwardDestination('');
  }, [requisition?.id]);

  if (!requisition) return null;
  const isSupervisor = portal === 'supervisor';
  const status = requisition.status;
  const requestedAt = requisition.submittedAt || requisition.createdAt;
  const displayReference = requisitionDisplayReference(requisition);
  const otherUserId = isSupervisor ? requisition.requesterId : requisition.supervisorId;
  const items = requisition.items || [];
  const routingStock = requisition.routingStock || [];
  const routingProblems = routingStock.filter((line) => line.status !== 'Available');
  const canSendToStockKeeper = routingStock.length > 0 && routingProblems.length === 0;
  const total = items.length
    ? items.reduce((sum, item) => sum + Number(item.quantity) * Number(item.estimatedUnitCost), 0)
    : Number(requisition.total) || 0;
  const stockkeeperResponses = (requisition.activity || [])
    .filter((entry) => ['stock_request_accepted', 'stock_request_rejected'].includes(entry.action));
  const stockIssuances = (requisition.activity || [])
    .filter((entry) => entry.action === 'stock_issued');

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
        {!isSupervisor && isDraft(status) && onEdit && <button type="button" onClick={onEdit} className={secondaryButtonClass()}>
          <Pencil size={14} />Edit official form
        </button>}
        <PrintButton label="Print Request" />
        <DownloadButton type="requisition" id={requisition.id} format="pdf" label="PDF" />
        <DownloadButton type="requisition" id={requisition.id} format="xlsx" label="Excel" />
        <DownloadButton type="requisition" id={requisition.id} format="csv" label="CSV" />
      </div>}
    />

    {(error || notice) && <div className="mb-4 space-y-2">
      {error && <p role="alert" className="rounded-lg bg-white px-3 py-2 text-xs text-black">{error}</p>}
      {notice && <p className="rounded-lg bg-white px-3 py-2 text-xs text-black">{notice}</p>}
    </div>}

    <div className="grid gap-4 lg:grid-cols-2">
      <DetailSection title="Request details">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-4">
          <KeyValue label="Reference">{displayReference}</KeyValue>
          <KeyValue label="Requester">{requisition.requester || '—'}</KeyValue>
          <KeyValue label="Department">{requisition.department || '—'}</KeyValue>
          <KeyValue label="Location">{requisition.location || '—'}</KeyValue>
          <KeyValue label="Requested At">{dateTimeLabel(requestedAt)}</KeyValue>
          <KeyValue label="Supervisor">{requisition.supervisorName || '—'}</KeyValue>
        </dl>
        {requisition.supervisorNotes && <p className="mt-4 rounded-lg bg-white p-3 text-xs leading-5 text-black">
          <strong>Supervisor note:</strong> {requisition.supervisorNotes}
        </p>}
        {requisition.informationResponse && <p className="mt-2 rounded-lg bg-white p-3 text-xs leading-5 text-black">
          <strong>Your response:</strong> {requisition.informationResponse}
        </p>}
        {otherUserId && onMessage && <button type="button" onClick={() => onMessage(otherUserId, requisition.id)}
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
        <div className="mt-3 flex justify-end border-t border-subtle pt-3 text-xs font-bold">
          Total <span className="ml-3 text-black">{currency(total)}</span>
        </div>
        {isSupervisor && requisition.routingStock?.length > 0 && <div className="mt-4 border-t border-subtle pt-4">
          <h3 className="mb-2 text-xs font-bold">Live stock availability</h3>
          <TableScroll minWidth={440}>
            <table className="w-full text-left text-xs">
              <thead className="bg-white text-[10px] uppercase text-black">
                <tr><th className="px-2 py-2">Item</th><th className="px-2 py-2">Requested</th><th className="px-2 py-2">Available</th><th className="px-2 py-2">Status</th></tr>
              </thead>
              <tbody className="divide-y">
                {requisition.routingStock.map((line) => <tr key={line.requisitionItemId}>
                  <td className="px-2 py-2 font-bold">{line.itemName}</td>
                  <td className="px-2 py-2">{line.quantity} {line.unit}</td>
                  <td className="px-2 py-2">{line.availableQuantity} {line.itemUnit || line.unit}</td>
                  <td className="px-2 py-2">{line.status}</td>
                </tr>)}
              </tbody>
            </table>
          </TableScroll>
        </div>}
      </DetailSection>
    </div>

    {!isSupervisor && (isDraft(status) || isInformationRequired(status)) && <DetailSection title={isDraft(status) ? 'Submit this request' : 'Respond and resubmit'}>
      <div className="space-y-4">
        {isInformationRequired(status) && <label className="block text-xs font-bold">
          Response to your Supervisor
          <textarea rows="3" required value={response} onChange={(event) => setResponse(event.target.value)}
            placeholder="Explain how you addressed the requested information…" className="field h-auto py-2" />
        </label>}
        <AttachmentPicker files={files} onChange={setFiles} error={error && error.includes('attachment') ? error : ''} />
        <button type="button" disabled={busy || (isInformationRequired(status) && !response.trim())}
          onClick={() => run(async () => {
            const attachments = files.length ? await filesToAttachments(files) : undefined;
            return isDraft(status)
              ? portalApi.submitRequesterRequest(requisition.id, { attachments })
              : portalApi.resubmitRequesterRequest(requisition.id, { response: response.trim(), attachments });
          }, 'Request submitted to your Supervisor.')} className={primaryButtonClass()}>
          <Send size={14} />{busy ? 'Submitting…' : isDraft(status) ? 'Submit to Supervisor' : 'Resubmit request'}
        </button>
        <p className="text-[10px] text-black">Attachments selected above are included when you submit or resubmit.</p>
      </div>
    </DetailSection>}

    {isSupervisor && isPendingApproval(status) && !requisition.routedAt
      && !requisition.routingDestination && <DetailSection title="Supervisor routing">
      <p className="mb-4 text-xs leading-5 text-black">
        Supervisors do not approve or reject requests. Route requests with sufficient stock to the Stock Keeper; route purchasing or payment needs to the Head of Department.
      </p>
      {routingStock.length === 0 && <div className="mb-4 rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs leading-5 text-black">
        Live stock availability could not be loaded for this request. Reopen the request, or send it to the Head of Department.
      </div>}
      {routingProblems.length > 0 && <div role="alert" data-routing-shortage
        className="mb-4 rounded-lg border px-3 py-3 text-xs leading-5"
        style={{ backgroundColor: '#FEE2E2', borderColor: '#FCA5A5', color: '#991B1B' }}>
        <p className="font-bold">Cannot send this request to Stock Keeper.</p>
        <ul className="mt-2 list-disc space-y-1 pl-4">
          {routingProblems.map((line) => <li key={line.requisitionItemId}>{routingProblemText(line)}</li>)}
        </ul>
        <p className="mt-2">Please use <strong>Send to Head of Department</strong> for purchasing or stock replenishment.</p>
      </div>}
      <label className="mb-4 block text-xs font-bold">
        Routing notes (optional)
        <textarea rows="2" value={routingComments} onChange={(event) => setRoutingComments(event.target.value)}
          placeholder="Add context for the next reviewer…" className="field mt-1.5 h-auto py-2" />
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy || !canSendToStockKeeper}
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
          <button type="button" disabled={busy || (confirmForwardDestination === 'Stock Keeper' && !canSendToStockKeeper)} onClick={confirmForward}
            className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs font-bold text-black hover:border-brand disabled:opacity-50">
            {busy ? 'Sending…' : `Confirm and send to ${confirmForwardDestination === 'Head of Department' ? 'Head of Department' : 'Stock Keeper'}`}
          </button>
        </div>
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
        <DownloadButton type="requisition" id={requisition.id} format="pdf" label="Download official PDF" />
      </div>
      <div className="max-h-[65vh] overflow-auto rounded-lg border border-brand bg-white p-3">
        <MaterialRequestDocument requisition={requisition} />
      </div>
    </Modal>}
  </Modal>;
}
