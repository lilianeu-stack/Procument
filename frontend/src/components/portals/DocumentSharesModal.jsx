import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Download, Eye, Inbox, Send } from 'lucide-react';
import Modal from '../ui/Modal.jsx';
import { api } from '../../services/api.js';
import { dateTimeLabel } from '../../utils/format.js';
import { EmptyState, ErrorState, LoadingState, TableScroll, secondaryButtonClass } from './PortalUi.jsx';

export default function DocumentSharesModal({
  box = 'received', initialShareId = null, onClose, onOpenDocument, onDownloadDocument
}) {
  const [shares, setShares] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [activeShareId, setActiveShareId] = useState(initialShareId || null);

  const loadDetail = useCallback(async (shareId) => {
    if (!shareId) return;
    setActiveShareId(shareId);
    setDetailLoading(true);
    setDetailError('');
    try {
      setDetail(await api(`/documents/archive/shares/${shareId}`));
    } catch (exception) {
      setDetailError(exception.message || 'The shared documents could not be opened.');
    } finally {
      setDetailLoading(false);
    }
  }, []);

  const loadList = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await api(`/documents/archive/shares?box=${box}`);
      setShares(response.shares || []);
    } catch (exception) {
      setError(exception.message || 'Shared documents could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [box]);

  useEffect(() => { void loadList(); }, [loadList]);
  useEffect(() => { if (initialShareId) void loadDetail(initialShareId); }, [initialShareId, loadDetail]);

  const title = box === 'sent' ? 'Documents shared by me' : 'Documents shared with me';
  const share = detail?.share;

  return <Modal title={title} size="xl" onClose={onClose}>
    {detail || detailLoading || detailError ? <div className="space-y-4">
      <button type="button" onClick={() => { setDetail(null); setDetailError(''); }}
        className="inline-flex items-center gap-1.5 text-xs font-bold text-black hover:underline">
        <ArrowLeft size={14} />All shared records
      </button>
      {detailLoading ? <LoadingState label="Loading shared documents…" />
        : detailError ? <ErrorState message={detailError} onRetry={() => loadDetail(activeShareId)} />
          : detail ? <>
            <section className="border border-brand bg-white">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-subtle px-4 py-3">
                <div>
                  <h3 className="text-sm font-extrabold text-black">
                    {share?.mine ? `From ${share.senderName}` : `To ${share.recipientName}`}
                  </h3>
                  <p className="mt-1 text-[11px] text-black">
                    {share?.mine ? `${share.senderEmail || ''}${share?.senderDepartment ? ` · ${share.senderDepartment}` : ''}`
                      : `${share?.recipientEmail || ''}${share?.recipientDepartment ? ` · ${share.recipientDepartment}` : ''}`}
                  </p>
                </div>
                <span className="text-[10px] font-bold text-black">{dateTimeLabel(share?.createdAt)}</span>
              </div>
              <dl className="grid gap-x-6 gap-y-3 p-4 text-xs sm:grid-cols-3">
                <div>
                  <dt className="text-[10px] font-bold uppercase tracking-wide text-black">Documents</dt>
                  <dd className="mt-1 font-extrabold text-black">{share?.documentCount || 0}</dd>
                </div>
                <div>
                  <dt className="text-[10px] font-bold uppercase tracking-wide text-black">Viewed</dt>
                  <dd className="mt-1 font-semibold text-black">{share?.viewedAt ? dateTimeLabel(share.viewedAt) : 'Not yet'}</dd>
                </div>
                <div className="sm:col-span-1">
                  <dt className="text-[10px] font-bold uppercase tracking-wide text-black">Message</dt>
                  <dd className="mt-1 whitespace-pre-wrap font-semibold text-black">{share?.message || 'No message.'}</dd>
                </div>
              </dl>
            </section>

            <section className="border border-brand bg-white">
              <h3 className="border-b border-subtle px-4 py-3 text-xs font-extrabold uppercase tracking-wide text-black">
                Shared documents
              </h3>
              {detail.items?.length ? <TableScroll minWidth={820}>
                <table className="w-full text-left text-xs">
                  <thead className="bg-white text-[10px] uppercase text-black">
                    <tr>{['Reference', 'Title', 'Type', 'Department', 'Created', 'Access', 'Actions'].map((heading) =>
                      <th key={heading} className="whitespace-nowrap px-3 py-3 font-bold">{heading}</th>)}</tr>
                  </thead>
                  <tbody className="divide-y divide-subtle">
                    {detail.items.map((item) => <tr key={item.id} className="align-top">
                      <td className="px-3 py-3 font-bold text-black">{item.reference || '—'}</td>
                      <td className="max-w-[240px] px-3 py-3">{item.title || '—'}</td>
                      <td className="px-3 py-3">{item.documentType || '—'}</td>
                      <td className="px-3 py-3">{item.department || '—'}</td>
                      <td className="whitespace-nowrap px-3 py-3">{dateTimeLabel(item.createdAt)}</td>
                      <td className="px-3 py-3">
                        {item.authorized
                          ? <span className="font-bold text-black">Authorized</span>
                          : <span className="font-bold text-black">Restricted</span>}
                      </td>
                      <td className="px-3 py-3">
                        {item.authorized ? <div className="flex flex-wrap gap-1.5">
                          <button type="button" onClick={() => onOpenDocument?.(item)}
                            className="inline-flex items-center gap-1 border border-brand bg-white px-2 py-1 text-[10px] font-bold text-black hover:bg-hover">
                            <Eye size={12} />View
                          </button>
                          <button type="button" onClick={() => onDownloadDocument?.(item)}
                            className="inline-flex items-center gap-1 border border-brand bg-white px-2 py-1 text-[10px] font-bold text-black hover:bg-hover">
                            <Download size={12} />PDF
                          </button>
                        </div> : <span className="text-[10px] text-black">Your role cannot open this document.</span>}
                      </td>
                    </tr>)}
                  </tbody>
                </table>
              </TableScroll> : <EmptyState title="No documents in this share" description="The sender's selection no longer resolves to available documents." />}
            </section>
          </> : null}
    </div> : <>
      {loading ? <LoadingState label="Loading shared documents…" />
        : error ? <ErrorState message={error} onRetry={loadList} />
          : shares.length ? <TableScroll minWidth={760}>
            <table className="w-full text-left text-xs">
              <thead className="bg-white text-[10px] uppercase text-black">
                <tr>{[box === 'sent' ? 'Recipient' : 'Sender', 'Department', 'Shared', 'Documents', 'Message', 'Viewed', 'Actions'].map((heading) =>
                  <th key={heading} className="whitespace-nowrap px-3 py-3 font-bold">{heading}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-subtle">
                {shares.map((entry) => <tr key={entry.id} className="align-top">
                  <td className="px-3 py-3">
                    <span className="block font-bold text-black">{box === 'sent' ? entry.recipientName : entry.senderName}</span>
                    <span className="mt-1 block text-[10px] text-black">{box === 'sent' ? entry.recipientEmail : entry.senderEmail}</span>
                  </td>
                  <td className="px-3 py-3">{box === 'sent' ? entry.recipientDepartment || '—' : entry.senderDepartment || '—'}</td>
                  <td className="whitespace-nowrap px-3 py-3">{dateTimeLabel(entry.createdAt)}</td>
                  <td className="px-3 py-3 font-bold text-black">{entry.documentCount}</td>
                  <td className="max-w-[240px] px-3 py-3">{entry.message || '—'}</td>
                  <td className="px-3 py-3">{entry.viewedAt ? dateTimeLabel(entry.viewedAt) : 'Not yet'}</td>
                  <td className="px-3 py-3">
                    <button type="button" onClick={() => loadDetail(entry.id)} className={secondaryButtonClass()}>
                      Open
                    </button>
                  </td>
                </tr>)}
              </tbody>
            </table>
          </TableScroll> : <EmptyState
            title={box === 'sent' ? 'No shared documents sent' : 'No shared documents received'}
            description={box === 'sent' ? 'Documents you share from the archive appear here.' : 'Documents shared with you appear here and in your notifications.'}
            action={box === 'sent' ? <Send size={16} className="mx-auto text-black" /> : <Inbox size={16} className="mx-auto text-black" />} />}
    </>}
  </Modal>;
}
