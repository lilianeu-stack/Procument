import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, CheckCircle2, FileText, Search, Send, Users } from 'lucide-react';
import Modal from '../ui/Modal.jsx';
import { api } from '../../services/api.js';
import { LoadingState, primaryButtonClass, secondaryButtonClass } from './PortalUi.jsx';

function RecipientOption({ recipient, selected, onSelect }) {
  return <button type="button" onClick={() => onSelect(recipient.id)}
    className={`w-full border px-3 py-2.5 text-left transition-colors ${selected ? 'border-brand bg-hover' : 'border-subtle bg-white hover:bg-hover'}`}>
    <span className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-xs font-extrabold text-black">{recipient.name}</span>
      <span className="text-[10px] font-bold text-black">{recipient.roleLabel}</span>
    </span>
    <span className="mt-1 block text-[10px] text-black">
      {recipient.department} · {recipient.email}
    </span>
  </button>;
}

export default function DocumentShareModal({ documents = [], onClose, onShared, onError }) {
  const [recipients, setRecipients] = useState([]);
  const [recipientsLoading, setRecipientsLoading] = useState(true);
  const [recipientsError, setRecipientsError] = useState('');
  const [search, setSearch] = useState('');
  const [recipientId, setRecipientId] = useState('');
  const [message, setMessage] = useState('');
  const [step, setStep] = useState('compose');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setRecipientsLoading(true);
    setRecipientsError('');
    api('/documents/archive/share/recipients')
      .then((response) => { if (active) setRecipients(response.recipients || []); })
      .catch((exception) => { if (active) setRecipientsError(exception.message || 'Recipients could not be loaded.'); })
      .finally(() => { if (active) setRecipientsLoading(false); });
    return () => { active = false; };
  }, []);

  const filteredRecipients = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return recipients;
    return recipients.filter((recipient) =>
      `${recipient.name} ${recipient.email} ${recipient.department} ${recipient.roleLabel}`.toLowerCase().includes(term));
  }, [recipients, search]);

  const recipient = recipients.find((entry) => String(entry.id) === String(recipientId)) || null;
  const uniqueDocuments = useMemo(() => {
    const seen = new Set();
    return documents.filter((document) => {
      const key = `${document.sourceKey}:${document.recordId}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [documents]);

  async function send() {
    if (!recipient || !uniqueDocuments.length || sending) return;
    setSending(true);
    setError('');
    try {
      const result = await api('/documents/archive/shares', {
        method: 'POST',
        body: JSON.stringify({
          recipientId: recipient.id,
          message,
          documents: uniqueDocuments.map((document) => ({
            sourceKey: document.sourceKey,
            recordId: document.recordId
          }))
        })
      });
      onShared?.(result);
      onClose?.();
    } catch (exception) {
      const message = exception.message || 'The documents could not be shared.';
      setError(message);
      onError?.(message);
    } finally {
      setSending(false);
    }
  }

  return <Modal title="Share selected documents" size="xl" onClose={onClose}>
    <div className="space-y-4 text-xs text-black">
      {step === 'compose' ? <>
        <section className="border border-brand bg-white">
          <div className="flex items-center justify-between gap-3 border-b border-subtle px-4 py-3">
            <h3 className="text-xs font-extrabold uppercase tracking-wide text-black">Selected documents</h3>
            <span className="text-[10px] font-bold text-black">{uniqueDocuments.length} document{uniqueDocuments.length === 1 ? '' : 's'}</span>
          </div>
          <div className="max-h-44 overflow-auto p-3">
            {uniqueDocuments.length ? uniqueDocuments.map((document) => <div key={`${document.sourceKey}:${document.recordId}`}
              className="flex items-start gap-2 border-b border-subtle py-1.5 last:border-b-0">
              <FileText size={13} className="mt-0.5 shrink-0 text-black" aria-hidden="true" />
              <span className="min-w-0">
                <span className="block truncate font-bold text-black">{document.reference || 'Document'}</span>
                <span className="block truncate text-[10px] text-black">{document.title || document.documentType || ''}</span>
              </span>
            </div>) : <p className="text-black">No documents are selected.</p>}
          </div>
        </section>

        <section className="border border-brand bg-white">
          <div className="border-b border-subtle px-4 py-3">
            <h3 className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wide text-black"><Users size={14} />Recipient</h3>
            <p className="mt-1 text-[10px] text-black">Only registered users authorized to receive archived documents are shown.</p>
          </div>
          <div className="p-3">
            <label className="block text-[10px] font-bold text-black">Search recipients
              <span className="relative mt-1 block">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-black" />
                <input value={search} onChange={(event) => setSearch(event.target.value)}
                  placeholder="Name, department, role or email" className="field pl-9" />
              </span>
            </label>
            {recipientsLoading ? <div className="mt-3"><LoadingState label="Loading recipients…" /></div>
              : recipientsError ? <p role="alert" className="mt-3 border border-red-300 bg-red-50 px-3 py-2 font-semibold text-black">{recipientsError}</p>
                : <div className="mt-3 max-h-56 space-y-2 overflow-auto">
                  {filteredRecipients.length ? filteredRecipients.map((entry) =>
                    <RecipientOption key={entry.id} recipient={entry} selected={String(entry.id) === String(recipientId)} onSelect={setRecipientId} />)
                    : <p className="px-1 py-3 text-black">No authorized recipient matches this search.</p>}
                </div>}
          </div>
        </section>

        <label className="block text-[10px] font-bold text-black">Optional message
          <textarea value={message} onChange={(event) => setMessage(event.target.value)} rows={3} maxLength={2000}
            placeholder="Add a note for the recipient" className="field mt-1 h-auto w-full py-2" />
          <span className="mt-1 block text-right font-normal text-[10px] text-black">{message.length}/2000</span>
        </label>

        {error && <p role="alert" className="border border-red-300 bg-red-50 px-4 py-3 font-semibold text-black">{error}</p>}

        <div className="flex flex-wrap justify-end gap-2 border-t border-subtle pt-4">
          <button type="button" onClick={onClose} className={secondaryButtonClass()}>Cancel</button>
          <button type="button" disabled={!recipient || !uniqueDocuments.length} onClick={() => { setError(''); setStep('review'); }}
            className={primaryButtonClass('disabled:opacity-40')}>
            Review before sharing
          </button>
        </div>
      </> : <>
        <section className="border border-brand bg-white">
          <h3 className="border-b border-subtle px-4 py-3 text-xs font-extrabold uppercase tracking-wide text-black">Final review</h3>
          <dl className="grid gap-x-6 gap-y-3 p-4 sm:grid-cols-2">
            <div>
              <dt className="text-[10px] font-bold uppercase tracking-wide text-black">Recipient</dt>
              <dd className="mt-1 font-semibold text-black">{recipient?.name || '—'}</dd>
            </div>
            <div>
              <dt className="text-[10px] font-bold uppercase tracking-wide text-black">Department</dt>
              <dd className="mt-1 font-semibold text-black">{recipient?.department || '—'}</dd>
            </div>
            <div>
              <dt className="text-[10px] font-bold uppercase tracking-wide text-black">Role</dt>
              <dd className="mt-1 font-semibold text-black">{recipient?.roleLabel || '—'}</dd>
            </div>
            <div>
              <dt className="text-[10px] font-bold uppercase tracking-wide text-black">Documents</dt>
              <dd className="mt-1 font-semibold text-black">{uniqueDocuments.length}</dd>
            </div>
            {message && <div className="sm:col-span-2">
              <dt className="text-[10px] font-bold uppercase tracking-wide text-black">Message</dt>
              <dd className="mt-1 whitespace-pre-wrap font-semibold text-black">{message}</dd>
            </div>}
          </dl>
        </section>

        <section className="border border-brand bg-white">
          <h3 className="border-b border-subtle px-4 py-3 text-xs font-extrabold uppercase tracking-wide text-black">
            Documents to share ({uniqueDocuments.length})
          </h3>
          <ul className="max-h-52 overflow-auto p-3">
            {uniqueDocuments.map((document) => <li key={`${document.sourceKey}:${document.recordId}`}
              className="flex items-start gap-2 border-b border-subtle py-1.5 last:border-b-0">
              <CheckCircle2 size={13} className="mt-0.5 shrink-0 text-black" aria-hidden="true" />
              <span className="min-w-0">
                <span className="block truncate font-bold text-black">{document.reference || 'Document'}</span>
                <span className="block truncate text-[10px] text-black">{document.title || document.documentType || ''}</span>
              </span>
            </li>)}
          </ul>
        </section>

        {error && <p role="alert" className="border border-red-300 bg-red-50 px-4 py-3 font-semibold text-black">{error}</p>}

        <div className="flex flex-wrap justify-between gap-2 border-t border-subtle pt-4">
          <button type="button" disabled={sending} onClick={() => setStep('compose')} className={secondaryButtonClass('disabled:opacity-40')}>
            <ArrowLeft size={14} />Back
          </button>
          <button type="button" disabled={sending || !recipient || !uniqueDocuments.length} onClick={send}
            className={primaryButtonClass('disabled:opacity-40')}>
            <Send size={14} />{sending ? 'Sending…' : 'Send Documents'}
          </button>
        </div>
      </>}
    </div>
  </Modal>;
}
