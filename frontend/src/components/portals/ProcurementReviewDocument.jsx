import { ClipboardCheck, Download, Eye } from 'lucide-react';
import PrintButton from '../ui/PrintButton.jsx';
import { exportActionClass } from '../ui/exportActionStyle.js';
import RecordDocument from '../documents/RecordDocument.jsx';
import { dateTimeLabel } from '../../utils/format.js';

function hasValue(value) {
  return value !== null && value !== undefined && String(value).trim() !== '';
}

function statusTone(status = '') {
  const value = String(status).toLowerCase();
  if (/partial|pending|sent|await|evaluat|open|collect/.test(value)) return 'border-amber-300 bg-amber-50 text-black';
  if (/approved|accepted|paid|received|awarded|submitted|completed|recorded/.test(value)) return 'border-emerald-300 bg-emerald-50 text-black';
  if (/reject|denied|cancel|returned/.test(value)) return 'border-red-300 bg-red-50 text-black';
  return 'border-brand bg-white text-black';
}

function responsibleFor(official) {
  const signature = (official?.signatures || [])[0];
  if (signature?.name) return signature.name;
  const field = (official?.meta || []).find((entry) =>
    /requester|approver|supervisor|received by|prepared|supplier|created by/i.test(entry.label));
  return field?.value || '';
}

function DocumentCard({
  document: entry, index, onViewDocument, onDownloadDocument, onPrintDocument, onDownloadAttachment
}) {
  const official = entry.official || {};
  const reference = official.reference || entry.reference || '';
  const date = official.date || entry.date || null;
  const responsible = responsibleFor(official);

  if (!entry.available || entry.kind === 'missing' || !entry.official) {
    return <article className="border border-dashed border-brand bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-[10px] font-extrabold uppercase tracking-[.12em] text-black">{entry.title || 'Workflow document'}</p>
          <p className="mt-1 text-[11px] text-black">
            PR reference: {reference || entry.reference || 'No document reference recorded'}
            {entry.date && <> · {dateTimeLabel(entry.date)}</>}
          </p>
        </div>
        <span className={`border px-2 py-0.5 text-[10px] font-bold ${statusTone(entry.status)}`}>
          {entry.status || 'Not available'}
        </span>
      </div>
      <p className="mt-3 border border-subtle bg-white px-3 py-2 text-[11px] leading-5 text-black">
        {entry.message || 'This workflow document has not been generated or uploaded yet.'}
      </p>
    </article>;
  }

  return <article className="border border-brand bg-white">
    <header className="flex flex-wrap items-start justify-between gap-2 border-b border-subtle px-4 py-3">
      <div className="min-w-0">
        <p className="text-[10px] font-extrabold uppercase tracking-[.12em] text-black">
          {index + 1}. {entry.title || official.title || 'Workflow document'}
        </p>
        <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-black">
          <span><strong>Reference:</strong> {reference || '—'}</span>
          <span><strong>Date:</strong> {hasValue(date) ? dateTimeLabel(date) : '—'}</span>
          <span><strong>Responsible:</strong> {responsible || '—'}</span>
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={`border px-2 py-0.5 text-[10px] font-bold ${statusTone(entry.status || official.status)}`}>
          {entry.status || official.status || 'Recorded'}
        </span>
        {entry.source && <button type="button" onClick={() => onViewDocument?.(entry.source)} title="Open this document on its own"
          className="inline-flex items-center gap-1 border border-brand bg-white px-2 py-1 text-[10px] font-bold text-black hover:bg-hover">
          <Eye size={12} />{entry.sourceActionLabel || 'View'}
        </button>}
        {entry.source && !entry.sourceActionLabel && <button type="button" onClick={() => onDownloadDocument?.(entry.source)} title="Download this document as PDF"
          className={`no-print ${exportActionClass}`}>
          <Download size={16} />Download PDF
        </button>}
        <PrintButton label="Print" title="Print this document"
          onClick={entry.source && !entry.sourceActionLabel ? () => onPrintDocument?.(entry.source) : undefined} />
      </div>
    </header>
    <div className="space-y-4 p-4">
      <RecordDocument document={official} />
      {entry.attachmentCount > 0 && <p className="text-[10px] text-black">
        {entry.attachmentCount} supporting attachment{entry.attachmentCount === 1 ? '' : 's'} linked to this record.
      </p>}
      {entry.attachments?.length > 0 && <section className="space-y-2 border-t border-subtle pt-3">
        <h4 className="text-[10px] font-extrabold uppercase tracking-wide text-black">Attachments</h4>
        {entry.attachments.map((attachment) => <div key={attachment.id}
          className="flex flex-wrap items-center justify-between gap-2 border border-subtle px-3 py-2 text-[10px]">
          <span className="min-w-0 text-black">
            <strong>{attachment.fileName}</strong>
            <span className="ml-2">{attachment.documentType || attachment.mimeType}</span>
          </span>
          {attachment.downloadUrl && <button type="button"
            onClick={() => onDownloadAttachment?.(attachment)}
            className="inline-flex shrink-0 items-center gap-1 border border-brand bg-white px-2 py-1 font-bold text-black hover:bg-hover">
            <Download size={12} />Download
          </button>}
        </div>)}
      </section>}
    </div>
  </article>;
}

export default function ProcurementReviewDocument({
  review, onViewDocument, onDownloadDocument, onPrintDocument, onDownloadAttachment
}) {
  if (!review?.stages?.length) {
    return <div className="border border-brand bg-white px-4 py-6 text-center text-xs font-semibold text-black">
      No procurement workflow could be assembled for this document.
    </div>;
  }
  return <div className="space-y-6">
    <section className="border border-brand bg-white px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-[.14em] text-black">
            <ClipboardCheck size={13} />
            {review.workflow === 'finance-service-pr' ? 'Finance Service PR Review'
              : review.workflow === 'procurement-goods-pr' ? 'Procurement Goods PR Review'
                : 'Procurement document review'}
          </p>
          <h2 className="mt-1 text-sm font-extrabold text-black">
            {review.root?.requestReference || 'Complete procurement file'}
          </h2>
        </div>
        <p className="max-w-xl text-[10px] leading-5 text-black">
          Every stage below is retrieved from its real workflow records. Missing, pending and
          not-applicable stages are shown as they are — nothing is invented.
        </p>
      </div>
      {review.notice && <p className="mt-3 border border-subtle bg-white px-3 py-2 text-[11px] leading-5 text-black">{review.notice}</p>}
    </section>

    {review.stages.map((stage, stageIndex) => <section key={`${stage.key}-${stageIndex}`} className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-brand pb-2">
        <h3 className="text-xs font-extrabold uppercase tracking-wide text-black">{stage.title}</h3>
        <div className="flex flex-wrap items-center gap-2">
          {stage.applicable === false && <span className="border border-subtle bg-white px-2 py-0.5 text-[10px] font-bold text-black">Not applicable</span>}
          <span className={`border px-2 py-0.5 text-[10px] font-bold ${statusTone(stage.status)}`}>
            {stage.status || 'Recorded'}
          </span>
        </div>
      </div>
      {(stage.documents || []).length
        ? (stage.documents || []).map((document, index) => <DocumentCard key={`${stage.key}-${document.source?.sourceKey || document.title}-${document.source?.recordId || index}`}
          document={document} index={index}
          onViewDocument={onViewDocument} onDownloadDocument={onDownloadDocument} onPrintDocument={onPrintDocument}
          onDownloadAttachment={onDownloadAttachment} />)
        : <p className="border border-dashed border-brand bg-white px-3 py-2 text-[11px] text-black">No document exists yet for this stage.</p>}
    </section>)}
  </div>;
}
