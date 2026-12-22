import { useEffect, useRef, useState } from 'react';
import { FileSpreadsheet, FileText } from 'lucide-react';
import { downloadRecord, downloadReport } from '../../utils/exports.js';
import { exportActionClass } from './exportActionStyle.js';

const ICONS = { pdf: FileText, xlsx: FileSpreadsheet };
const FORMAT_LABELS = { pdf: 'Download PDF', xlsx: 'Download Excel' };

export default function DownloadButton({
  exportKey, type, id, format = 'pdf', params = {}, reference = '',
  label, className = '', variant = 'secondary', tone = 'default', onSuccess, onError
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const timer = useRef(null);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  async function handleClick() {
    setBusy(true);
    setMessage('');
    try {
      const filename = type && id
        ? await downloadRecord({ type, id, format, params })
        : await downloadReport({ key: exportKey, format, params, reference });
      setMessage({ type: 'success', text: `Saved ${filename}` });
      onSuccess?.(filename);
    } catch (error) {
      setMessage({ type: 'error', text: error.message || 'The download could not be completed.' });
      onError?.(error);
    } finally {
      setBusy(false);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setMessage(''), 4500);
    }
  }

  const Icon = ICONS[format] || FileText;
  const text = label || `Download ${FORMAT_LABELS[format] || format.toUpperCase()}`;
  return <span className="relative inline-flex no-print">
    <button
      type="button"
      onClick={handleClick}
      disabled={busy}
      className={`${exportActionClass} ${className}`}
    >
      <Icon size={16} aria-hidden="true" />
      {busy ? 'Preparing…' : FORMAT_LABELS[format] || text}
    </button>
    {message && <span
      role={message.type === 'error' ? 'alert' : 'status'}
      className={`fixed left-1/2 top-5 z-[130] -translate-x-1/2 rounded-xl border px-5 py-3 text-center text-sm font-semibold shadow-lg ${
        message.type === 'error' ? 'border-red-300 bg-red-100 text-black' : 'border-brand bg-hover text-black'
      }`}
    >{message.text}</span>}
  </span>;
}
