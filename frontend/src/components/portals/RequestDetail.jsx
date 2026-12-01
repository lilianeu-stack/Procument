import { useEffect, useState } from 'react';
import { CheckCircle2, FileText, Info, MessageSquare, Pencil, Send, XCircle } from 'lucide-react';
import Modal from '../ui/Modal.jsx';
import MaterialRequestDocument from '../documents/MaterialRequestDocument.jsx';
import StatusBadge from '../ui/StatusBadge.jsx';
import DownloadButton from '../ui/DownloadButton.jsx';
import PrintButton from '../ui/PrintButton.jsx';
import PrintHeader from '../ui/PrintHeader.jsx';
import SignatureUpload from '../ui/SignatureUpload.jsx';
import {
  AttachmentPicker, KeyValue,
  PageHeader, PortalBadge, TableScroll, primaryButtonClass, secondaryButtonClass
} from './PortalUi.jsx';
import { currency, dateTimeLabel } from '../../utils/format.js';
import { requisitionDisplayReference } from '../../utils/requisitionDisplay.js';
import { filesToAttachments } from '../../utils/attachments.js';
import {
  decisionLabel, decisionTone, isDraft, isInformationRequired, isPendingApproval
} from '../../utils/status.js';

function DetailSection({ title, children }) {
  return <section className="rounded-xl border border-brand bg-white">
    <header className="border-b border-subtle px-4 py-3 text-xs font-bold">{title}</header>
    <div className="p-4">{children}</div>
  </section>;
}

export default function RequestDetail({
  requisition, portal = 'requester', onClose, portalApi, onMessage, onChanged, onEdit
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reason, setReason] = useState('');
  const [response, setResponse] = useState('');
  const [files, setFiles] = useState([]);
  const [pendingDecision, setPendingDecision] = useState('');
  const [showOfficial, setShowOfficial] = useState(false);
  const [approvalSignature, setApprovalSignature] = useState(null);

  useEffect(() => {
    setApprovalSignature(null);
  }, [requisition?.id]);

  if (!requisition) return null;
  const isSupervisor = portal === 'supervisor';
  const status = requisition.status;
  const requestedAt = requisition.submittedAt || requisition.createdAt;
  const displayReference = requisitionDisplayReference(requisition);
  const otherUserId = isSupervisor ? requisition.requesterId : requisition.supervisorId;
  const items = requisition.items || [];
  const total = items.length
    ? items.reduce((sum, item) => sum + Number(item.quantity) * Number(item.estimatedUnitCost), 0)
    : Number(requisition.total) || 0;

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
    if (pendingDecision !== 'Approve' && !reason.trim()) {
      setError('A reason is required when rejecting or requesting information.');
      return;
    }
    await run(
      () => portalApi.decideRequest(requisition.id, {
        decision: pendingDecision,
        reason: reason.trim(),
        ...(pendingDecision === 'Approve' && approvalSignature ? { signature: approvalSignature } : {})
      }),
      'Decision recorded.'
    );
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
        <PortalBadge tone={decisionTone(requisition.supervisorDecision)}>
          Supervisor: {decisionLabel(requisition.supervisorDecision)}
        </PortalBadge>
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
          <KeyValue label="Estimated total"><span className="text-black">{currency(total)}</span></KeyValue>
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
              <tr><th className="px-2 py-2">Item</th><th className="px-2 py-2">Qty</th><th className="px-2 py-2">Unit cost</th><th className="px-2 py-2">Remarks</th><th className="px-2 py-2 text-right">Total</th></tr>
            </thead>
            <tbody className="divide-y">
              {items.map((item) => <tr key={item.id}>
                <td className="px-2 py-2 font-bold">{item.itemName}{item.description && <div className="text-[10px] font-normal text-black">{item.description}</div>}</td>
                <td className="px-2 py-2">{item.quantity} {item.unit}</td>
                <td className="px-2 py-2">{currency(item.estimatedUnitCost)}</td>
                <td className="px-2 py-2 text-black">{item.remarks || '—'}</td>
                <td className="px-2 py-2 text-right font-bold">{currency(item.lineTotal ?? item.quantity * item.estimatedUnitCost)}</td>
              </tr>)}
            </tbody>
          </table>
        </TableScroll> : <p className="text-xs text-black">No items recorded.</p>}
        <div className="mt-3 flex justify-end border-t border-subtle pt-3 text-xs font-bold">
          Total <span className="ml-3 text-black">{currency(total)}</span>
        </div>
        {isSupervisor && (isPendingApproval(status) || requisition.supervisorDecision === 'Approved') && <div className="mt-4 grid gap-3 border-t border-subtle pt-4 sm:grid-cols-2">
          <label className="block text-xs font-bold">
            Approved by
            <input readOnly value={requisition.supervisorName || '—'} className="field mt-1.5 bg-white" />
          </label>
          <SignatureUpload
            label="Approved by signature"
            value={isPendingApproval(status) ? approvalSignature : requisition.supervisorSignature || null}
            onChange={setApprovalSignature}
            disabled={!isPendingApproval(status)}
          />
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

    {isSupervisor && status === 'Approved by Supervisor' && requisition.supervisorDecision === 'Approved' && !requisition.forwardedBySupervisor && <DetailSection title="Forward to Procurement">
      <p className="mb-3 text-xs leading-5 text-black">
        This older approval was recorded before approvals began forwarding automatically. Forwarding now sends the
        complete original request and every attachment to Procurement, notifies the team and the Requester, and cannot
        be undone or repeated.
      </p>
      <button type="button" disabled={busy} onClick={() => run(
        () => portalApi.forwardRequest(requisition.id),
        'Request forwarded to Procurement.'
      )} className={primaryButtonClass()}>
        <Send size={14} />{busy ? 'Forwarding…' : 'Forward to Procurement'}
      </button>
    </DetailSection>}

    {isSupervisor && isPendingApproval(status) && <DetailSection title="Decision">
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2">
          {[
            { value: 'Approve', icon: CheckCircle2, className: 'border-brand bg-white text-black' },
            { value: 'Reject', icon: XCircle, className: 'border-brand bg-white text-black' },
            { value: 'Request Information', icon: Info, className: 'border-brand bg-white text-black' }
          ].map(({ value, icon: Icon, className }) => <button key={value} type="button" disabled={busy}
            onClick={() => { setPendingDecision(value); setError(''); }}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-bold ${pendingDecision === value ? 'ring-2 ring-brand' : ''} ${className}`}>
            <Icon size={14} />{value === 'Approve' ? 'Approve & send to Procurement' : value}
          </button>)}
        </div>
        {pendingDecision && <label className="block text-xs font-bold">
          {pendingDecision === 'Approve' ? 'Note (optional)' : 'Reason (required)'}
          <textarea rows="3" value={reason} onChange={(event) => setReason(event.target.value)}
            placeholder={pendingDecision === 'Approve' ? 'Optional decision note…' : 'Explain your decision…'}
            className="field h-auto py-2" />
        </label>}
        <button type="button" disabled={busy || !pendingDecision} onClick={confirmDecision} className={primaryButtonClass()}>
          <CheckCircle2 size={14} />{busy ? 'Saving…' : 'Confirm decision'}
        </button>
        <p className="text-[10px] text-black">A decision can only be recorded once. Already-decided requests cannot be actioned again.</p>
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
