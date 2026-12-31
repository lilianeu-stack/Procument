import { useEffect, useRef, useState } from 'react';
import { Check, Download, Send, Trash2, Upload, X } from 'lucide-react';
import PageCard, { ErrorMessage } from '../components/ui/PageCard.jsx';
import Breadcrumbs from '../components/ui/Breadcrumbs.jsx';
import ViewButton from '../components/ui/ViewButton.jsx';
import { api, apiBlob } from '../services/api.js';

const createButtonClass = 'inline-flex min-h-9 items-center justify-center gap-2 rounded-lg bg-brand px-4 py-2 text-xs font-bold text-black transition-colors hover:bg-accent-tint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50';
const secondaryButtonClass = 'inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-brand bg-white px-3 py-2 text-xs font-bold text-black transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:cursor-not-allowed disabled:opacity-50';

const MAX_DOC_BYTES = 5 * 1024 * 1024;
const UPLOAD_CATEGORIES = [
  ['ebm', 'EBM'],
  ['cit', 'CIT'],
  ['evaluationReport', 'Evaluation Report']
];

function readFileAsDocument(file) {
  return new Promise((resolve, reject) => {
    if (!file) return resolve(null);
    if (file.size > MAX_DOC_BYTES) return reject(new Error(`${file.name} must be smaller than 5 MB.`));
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    reader.onload = () => resolve({
      fileName: file.name,
      mimeType: file.type || 'application/octet-stream',
      data: String(reader.result || '')
    });
    reader.readAsDataURL(file);
  });
}

export default function SendToFinancePage({
  order, onNavigateToParent, parentLabel = 'Goods receipts', readOnly = false, onDecisionComplete
}) {
  const [financePackage, setFinancePackage] = useState(null);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [removingDocumentId, setRemovingDocumentId] = useState(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [decisionReason, setDecisionReason] = useState('');
  const [decisionBusy, setDecisionBusy] = useState(false);
  const [files, setFiles] = useState({ ebm: null, cit: null, evaluationReport: null });
  const [preview, setPreview] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [previewHtml, setPreviewHtml] = useState('');
  const previewUrlRef = useRef(null);

  async function loadPackage() {
    const data = await api(`/goods-receipts/finance-package/${order.id}`);
    setFinancePackage(data.package || null);
    return data.package || null;
  }

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    loadPackage()
      .catch((exception) => { if (active) setError(exception.message || 'Could not load finance documents.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [order.id]);

  useEffect(() => () => {
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
  }, []);

  async function viewDocument(url, title, downloadName) {
    if (!url) return;
    setPreview({ title, url, downloadName });
    setPreviewLoading(true);
    setPreviewError('');
    setPreviewHtml('');
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    try {
      const blob = await apiBlob(url);
      const objectUrl = URL.createObjectURL(blob);
      previewUrlRef.current = objectUrl;
      let html = '';
      const mime = String(blob.type || '').toLowerCase();
      const name = String(downloadName || title || '').toLowerCase();
      if (mime.includes('word') || name.endsWith('.doc') || name.endsWith('.docx')) {
        if (name.endsWith('.doc')) {
          throw new Error('Legacy .doc files cannot be previewed here. Download the file to open it in Microsoft Word.');
        }
        const mammoth = await import('mammoth/mammoth.browser');
        const result = await mammoth.convertToHtml({ arrayBuffer: await blob.arrayBuffer() });
        html = result.value || '';
      }
      setPreview({ title, url, downloadName, objectUrl, blob });
      setPreviewHtml(html);
    } catch (exception) {
      setPreviewError(exception.message || 'Could not load this document.');
    } finally {
      setPreviewLoading(false);
    }
  }

  function viewSelectedFile(file, label) {
    if (!file) return;
    setPreviewError('');
    setPreviewLoading(false);
    setPreviewHtml('');
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    const objectUrl = URL.createObjectURL(file);
    previewUrlRef.current = objectUrl;
    setPreview({
      title: `${label} · ${file.name}`,
      url: objectUrl,
      objectUrl,
      downloadName: file.name,
      blob: file
    });
    if (String(file.name || '').toLowerCase().endsWith('.docx')) {
      setPreviewLoading(true);
      import('mammoth/mammoth.browser')
        .then(async (mammoth) => {
          const result = await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() });
          setPreviewHtml(result.value || '');
        })
        .catch((exception) => setPreviewError(exception.message || 'Could not preview this Word document.'))
        .finally(() => setPreviewLoading(false));
    }
  }

  function downloadPreview() {
    if (!preview?.blob) return;
    const anchor = document.createElement('a');
    anchor.href = URL.createObjectURL(preview.blob);
    anchor.download = preview.downloadName || `${(preview.title || 'document').replace(/[^a-zA-Z0-9 _.-]/g, '_')}.pdf`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(anchor.href), 1000);
  }

  async function sendToFinance(event) {
    event.preventDefault();
    setSending(true);
    setError('');
    setNotice('');
    try {
      const [ebm, cit, evaluationReport] = await Promise.all([
        readFileAsDocument(files.ebm),
        readFileAsDocument(files.cit),
        readFileAsDocument(files.evaluationReport)
      ]);
      const result = await api('/goods-receipts/send-to-finance', {
        method: 'POST',
        body: JSON.stringify({
          purchaseOrderId: order.id,
          documents: { ebm, cit, evaluationReport }
        })
      });
      setNotice(result.message || 'Sent to Finance.');
      setFiles({ ebm: null, cit: null, evaluationReport: null });
      await loadPackage();
    } catch (exception) {
      setError(exception.message || 'Could not send to Finance.');
    } finally {
      setSending(false);
    }
  }

  async function uploadSelectedFiles() {
    const selected = Object.values(files).filter(Boolean);
    if (!selected.length) {
      setError('Choose EBM, CIT, or Evaluation Report files to upload.');
      return;
    }
    setUploading(true);
    setError('');
    setNotice('');
    try {
      const [ebm, cit, evaluationReport] = await Promise.all([
        readFileAsDocument(files.ebm),
        readFileAsDocument(files.cit),
        readFileAsDocument(files.evaluationReport)
      ]);
      const result = await api(`/goods-receipts/finance-package/${order.id}/documents`, {
        method: 'POST',
        body: JSON.stringify({ documents: { ebm, cit, evaluationReport } })
      });
      setNotice(result.message || 'Documents uploaded.');
      setFiles({ ebm: null, cit: null, evaluationReport: null });
      await loadPackage();
    } catch (exception) {
      setError(exception.message || 'Could not upload documents.');
    } finally {
      setUploading(false);
    }
  }

  async function removeUploadedFile(file) {
    if (!window.confirm(`Remove uploaded document "${file.fileName}"?`)) return;
    setRemovingDocumentId(file.id);
    setError('');
    setNotice('');
    try {
      const result = await api(`/goods-receipts/finance-package/${order.id}/documents/${file.id}`, {
        method: 'DELETE'
      });
      setNotice(result.message || 'Uploaded document removed.');
      await loadPackage();
    } catch (exception) {
      setError(exception.message || 'Could not remove the uploaded document.');
    } finally {
      setRemovingDocumentId(null);
    }
  }

  async function decidePayment(decision) {
    const paymentRequest = financePackage?.paymentRequest;
    const reason = decisionReason.trim();
    if (!paymentRequest?.id) {
      setError('The Finance payment request is not available.');
      return;
    }
    if (!reason) {
      setError('Enter a reason for the Finance decision.');
      return;
    }

    setDecisionBusy(true);
    setError('');
    setNotice('');
    let result;
    try {
      result = await api(`/payments/finance/requests/${paymentRequest.id}/decision`, {
        method: 'POST',
        body: JSON.stringify({ decision, reason })
      });
    } catch (exception) {
      setError(exception.message || 'Could not save the Finance decision.');
      setDecisionBusy(false);
      return;
    }

    if (!result.status) {
      setError('The Finance decision was saved without a status response.');
      setDecisionBusy(false);
      return;
    }
    const updatedRequest = {
      ...paymentRequest,
      status: result.status,
      financeDecision: result.decision,
      financeReason: reason
    };
    setFinancePackage((current) => current
      ? { ...current, paymentRequest: updatedRequest }
      : current);
    setDecisionReason('');
    setNotice(`Payment request ${decision.toLowerCase()} by Finance.`);
    onDecisionComplete?.({ ...result, purchaseOrderId: order.id });
    try {
      await loadPackage();
    } catch (exception) {
      setError(`Decision recorded, but the documents could not be refreshed: ${exception.message || 'refresh failed'}`);
    } finally {
      setDecisionBusy(false);
    }
  }

  const requiredDocuments = [
    ['Requisition', financePackage?.requisition],
    ['Quotations', financePackage?.quotations],
    ['Contract/PO', financePackage?.contractOrPo],
    ['Good Received Note/Delivery Note', financePackage?.grnOrDeliveryNote]
  ];
  const currentLabel = readOnly
    ? `${order.supplierName || 'Payment documents'} · ${order.reference}`
    : `Send to Finance · ${order.reference}`;

  return <div className="space-y-5">
    <Breadcrumbs items={[
      { label: parentLabel, onClick: onNavigateToParent },
      { label: currentLabel }
    ]} />
    <PageCard
      title={readOnly
        ? `Payment documents - ${order.supplierName || order.reference}`
        : `Send to Finance - ${order.reference}`}
      description={readOnly
        ? `Documents submitted to Finance for purchase order ${order.reference}.`
        : 'Review the required procurement documents and upload EBM, CIT, and Evaluation Report before sending to Finance.'}
    >
      <ErrorMessage>{error}</ErrorMessage>
      {notice && <p className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-black">{notice}</p>}
      {loading && <p className="text-xs font-semibold">Loading documents...</p>}
      {readOnly && financePackage?.paymentRequest?.status && <p className="mb-4 text-xs font-semibold">
        Payment status: {financePackage.paymentRequest.status}
      </p>}
      {readOnly && financePackage?.paymentRequest?.financeDecision && <p className="mb-4 text-xs">
        <span className="font-bold">Previous Finance decision:</span> {financePackage.paymentRequest.financeDecision}
        {financePackage.paymentRequest.financeReason && <span> — {financePackage.paymentRequest.financeReason}</span>}
      </p>}

      {financePackage && <form onSubmit={readOnly ? (event) => event.preventDefault() : sendToFinance} className="space-y-6">
        <section className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-widest text-black">Required documents (must be found)</p>
              <p className="mt-1 text-xs text-black">Click View to open the generated form.</p>
            </div>
            <span className={`rounded-full px-3 py-1 text-[10px] font-bold ${financePackage.canSend ? 'bg-emerald-50 text-black' : 'bg-red-50 text-black'}`}>
              {financePackage.canSend ? 'All required documents found' : 'Some required documents missing'}
            </span>
          </div>
          <div className="mt-4 space-y-2 text-xs">
            {requiredDocuments.map(([label, item]) => (
              <div key={label} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-100 px-3 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={item?.found ? 'text-black' : 'text-black'}>
                    {item?.found ? <Check size={14} aria-hidden="true" /> : <X size={14} aria-hidden="true" />}
                  </span>
                  <span className="font-bold text-black">{label}</span>
                  <span className="text-black">{item?.found ? item.reference || 'Found' : 'Missing'}</span>
                </div>
                {item?.found && item.viewUrl && <ViewButton
                  onClick={() => viewDocument(item.viewUrl, label)}
                />}
              </div>
            ))}
            {financePackage.financeFormUrl && <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-brand px-3 py-2.5">
              <span className="font-bold text-black">Finance payment form</span>
              <ViewButton
                onClick={() => viewDocument(financePackage.financeFormUrl, 'Finance payment form')}
              >View form</ViewButton>
            </div>}
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-[10px] font-bold uppercase tracking-widest text-black">Uploads (EBM, CIT, Evaluation Report)</p>
          <p className="mt-1 text-xs text-black">
            {readOnly ? 'Documents submitted by Procurement.' : 'View uploaded files or choose new ones to upload.'}
          </p>
          <div className="mt-4 space-y-3">
            {UPLOAD_CATEGORIES.map(([key, label]) => {
              const existing = (financePackage.uploads || []).filter((file) =>
                String(file.fileName || '').startsWith(`[${label}]`)
              );
              return <div key={key} className="rounded-lg border border-slate-100 p-3">
                <p className="text-xs font-bold text-black">{label}</p>
                {existing.length ? <div className="mt-2 space-y-2">
                  {existing.map((file) => <div key={file.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2">
                    <span className="break-all text-[11px] text-black">{file.fileName}</span>
                    <div className="flex flex-wrap items-center gap-2">
                      <ViewButton
                        onClick={() => viewDocument(file.viewUrl, file.fileName || label, file.fileName || label)}
                      >Review uploaded</ViewButton>
                      {!readOnly && <button type="button" disabled={removingDocumentId === file.id}
                        onClick={() => removeUploadedFile(file)}
                        className={secondaryButtonClass}>
                        <Trash2 size={12} aria-hidden="true" />
                        {removingDocumentId === file.id ? 'Removing…' : 'Remove'}
                      </button>}
                    </div>
                  </div>)}
                </div> : <p className="mt-1 text-[11px] text-black">Not uploaded yet</p>}
                {!readOnly && <input
                  type="file"
                  accept=".pdf,.png,.jpg,.jpeg,.doc,.docx,.xls,.xlsx"
                  onChange={(event) => setFiles((current) => ({ ...current, [key]: event.target.files?.[0] || null }))}
                  className="mt-2 block w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-normal"
                />}
                {!readOnly && files[key] && <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] font-normal text-black">
                  <span>Selected: {files[key].name}</span>
                  <div className="flex flex-wrap items-center gap-2">
                    <ViewButton onClick={() => viewSelectedFile(files[key], label)}>Review selected</ViewButton>
                    <button type="button"
                      onClick={() => setFiles((current) => ({ ...current, [key]: null }))}
                      className={secondaryButtonClass}>
                      <Trash2 size={12} aria-hidden="true" />Remove selected
                    </button>
                  </div>
                </div>}
              </div>;
            })}
          </div>
          {!readOnly && <div className="mt-3 flex justify-end">
            <button type="button" disabled={uploading || removingDocumentId !== null || Object.values(files).every((file) => !file)}
              onClick={uploadSelectedFiles} className={secondaryButtonClass}>
              <Upload size={13} aria-hidden="true" />{uploading ? 'Uploading…' : 'Upload selected files'}
            </button>
          </div>}
        </section>

        {!readOnly && <div className="flex flex-wrap justify-end gap-2 border-t border-subtle pt-4">
          <button type="submit" disabled={sending || uploading || removingDocumentId !== null || !financePackage.canSend} className={createButtonClass}>
            <Send size={14} aria-hidden="true" />{sending ? 'Sending…' : 'Send to Finance'}
          </button>
        </div>}
      </form>}
      {readOnly && ['Pending Finance Review', 'Returned for Clarification'].includes(financePackage?.paymentRequest?.status)
        && <section className="space-y-3 rounded-xl border border-brand bg-white p-4">
          <div>
            <h3 className="text-sm font-extrabold">Finance decision</h3>
            <p className="mt-1 text-xs text-black">A reason is required for both approval and rejection.</p>
          </div>
          <label className="block text-xs font-bold">Reason
            <textarea required maxLength={3000} rows={3} value={decisionReason}
              onChange={(event) => setDecisionReason(event.target.value)}
              className="field mt-1 w-full bg-white"
              placeholder="Explain why this payment package is approved or rejected." />
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={decisionBusy || !decisionReason.trim()}
              onClick={() => decidePayment('Approved')} className={createButtonClass}>
              <Check size={14} aria-hidden="true" />{decisionBusy ? 'Saving…' : 'Approve'}
            </button>
            <button type="button" disabled={decisionBusy || !decisionReason.trim()}
              onClick={() => decidePayment('Rejected')} className={secondaryButtonClass}>
              <X size={14} aria-hidden="true" />{decisionBusy ? 'Saving…' : 'Reject'}
            </button>
          </div>
        </section>}
    </PageCard>

    {preview && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-label={preview.title}>
      <div className="flex h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl bg-white shadow-xl">
        <div className="flex items-center justify-between gap-3 border-b border-subtle px-4 py-3">
          <h2 className="truncate text-sm font-extrabold text-black">{preview.title}</h2>
          <div className="flex items-center gap-2">
            {preview.blob && <button type="button" onClick={downloadPreview} className={secondaryButtonClass}>
              <Download size={14} aria-hidden="true" />Download
            </button>}
            <button type="button" onClick={() => setPreview(null)} className={secondaryButtonClass}>
              <X size={14} aria-hidden="true" />Close
            </button>
          </div>
        </div>
        <div className="flex-1 bg-slate-100">
          {previewLoading && <p className="p-6 text-xs font-semibold">Loading document...</p>}
          {previewError && <div className="p-6"><ErrorMessage>{previewError}</ErrorMessage></div>}
          {previewHtml && <article className="h-full overflow-auto bg-white p-6 sm:p-10">
            <div className="mx-auto max-w-4xl break-words [&_table]:border-collapse [&_td]:border [&_td]:border-slate-300 [&_td]:p-2 [&_th]:border [&_th]:border-slate-300 [&_th]:p-2"
              dangerouslySetInnerHTML={{ __html: previewHtml }} />
          </article>}
          {!previewHtml && preview.objectUrl && <iframe
            title={preview.title}
            src={preview.objectUrl}
            className="h-full w-full border-0"
          />}
        </div>
      </div>
    </div>}
  </div>;
}
