import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState
} from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, LoaderCircle, PackageMinus, X } from 'lucide-react';
import { api, setApiErrorHandler, setApiSuccessHandler } from '../services/api.js';

const NotificationContext = createContext(null);
const QUEUE_KEY = 'pims-pending-notifications';
const DEDUPE_WINDOW_MS = 90000;
const MAX_VISIBLE_TOASTS = 1;

export const NOTIFICATION_TYPES = ['error', 'warning', 'success', 'information', 'stock_issuance', 'processing'];

const TYPE_META = {
  error: { label: 'Operation Failed', icon: AlertCircle, background: '#FEE2E2', border: '#FCA5A5', accent: '#991B1B', button: '#DC2626', iconColor: '#DC2626' },
  warning: { label: 'Action Required', icon: AlertTriangle, background: '#FEE2E2', border: '#FCA5A5', accent: '#991B1B', button: '#DC2626', iconColor: '#DC2626' },
  success: { label: 'Success', icon: CheckCircle2, background: '#F0FDF4', border: '#16A34A', accent: '#166534', button: '#166534', iconColor: '#16A34A' },
  information: { label: 'Information', icon: Info, background: '#EFF6FF', border: '#2563EB', accent: '#1D4ED8', button: '#1D4ED8', iconColor: '#2563EB' },
  stock_issuance: { label: 'Stock Issuance', icon: PackageMinus, background: '#FFFFFF', border: '#4B5563', accent: '#111827', button: '#111827', iconColor: '#111827' },
  processing: { label: 'Processing', icon: LoaderCircle, background: '#F9FAFB', border: '#4B5563', accent: '#111827', button: '#111827', iconColor: '#111827' }
};

export function normalizeType(value) {
  const type = String(value || '').toLowerCase();
  if (type === 'info') return 'information';
  if (type === 'loading') return 'processing';
  return NOTIFICATION_TYPES.includes(type) ? type : 'information';
}

function readQueue() {
  try {
    const parsed = JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter((item) => item && typeof item === 'object') : [];
  } catch {
    return [];
  }
}

function writeQueue(items) {
  try {
    if (items.length) localStorage.setItem(QUEUE_KEY, JSON.stringify(items));
    else localStorage.removeItem(QUEUE_KEY);
  } catch { /* private browser storage can be unavailable */ }
}

export function isTransientNotice(item) {
  const title = String(item?.title || '');
  return item?.type === 'error' || title === 'Connection problem' || title === 'Operation failed';
}

function shouldRetryPersistence(error) {
  return !error?.status || error.status === 408 || error.status >= 500;
}

function moduleFromPath(path) {
  const value = String(path || '');
  if (value.startsWith('/payments')) return 'Payments';
  if (value.startsWith('/messages')) return 'Messages';
  if (value.startsWith('/notifications')) return 'Notifications';
  if (value.startsWith('/portal/requester')) return 'My Procurement Requests';
  if (value.startsWith('/portal/supervisor')) return 'Department Supervisor Portal';
  if (value.startsWith('/portal/stockkeeper')) return 'Stock Keeper Portal';
  if (value.startsWith('/rfqs')) return 'RFQs';
  if (value.startsWith('/purchase-order')) return 'Purchase orders';
  if (value.startsWith('/procurement')) return 'Procurement';
  if (value.startsWith('/inventory')) return 'Inventory';
  if (value.startsWith('/store-requests')) return 'Store requests';
  if (value.startsWith('/goods-receipts')) return 'Goods receipts';

  if (value.startsWith('/suppliers')) return 'Suppliers';
  if (value.startsWith('/email')) return 'Email';
  if (value.startsWith('/admin')) return 'Administration';
  return 'Workspace';
}

function FeedbackViewport({ toasts, onDismiss }) {
  if (!toasts.length) return null;
  const toast = toasts[toasts.length - 1];
  const meta = TYPE_META[toast.type] || TYPE_META.information;
  const Icon = meta.icon;
  const isError = toast.type === 'error';
  const isProcessing = toast.type === 'processing';
  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-4" aria-live="polite" aria-label="Action feedback">
      <div className="absolute inset-0 bg-black/20" onClick={isProcessing ? undefined : () => onDismiss(toast.id)} />
      <div
        role={isError ? 'alert' : 'status'}
        data-notification-type={toast.type}
        className="relative w-full max-w-md rounded-2xl border bg-white p-6 shadow-2xl"
        style={{ borderColor: meta.border, backgroundColor: meta.background }}
      >
        <div className="flex items-start gap-4">
          <div className="mt-0.5 rounded-full p-2" style={{ backgroundColor: '#FFFFFF', border: `1px solid ${meta.border}` }}>
            <Icon size={24} aria-hidden="true" className={isProcessing ? 'animate-spin' : ''} style={{ color: meta.iconColor || meta.accent }} />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-base font-extrabold" style={{ color: meta.accent }}>{toast.title}</p>
            <p className="mt-2 whitespace-pre-wrap text-sm leading-6" style={{ color: meta.accent }}>{toast.message}</p>
            {toast.recommendedAction && !toast.action && (
              <p className="mt-2 text-xs leading-5" style={{ color: meta.accent, opacity: 0.9 }}>{toast.recommendedAction}</p>
            )}
            {toast.module && <p className="mt-3 text-[11px]" style={{ color: meta.accent, opacity: 0.8 }}>{toast.module}</p>}
          </div>
          {!isProcessing && (
            <button type="button" onClick={() => onDismiss(toast.id)} aria-label={`Dismiss ${toast.title}`}
              className="rounded-md p-1 text-gray-600 hover:bg-white">
              <X size={16} aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="mt-5 flex items-center justify-end gap-2">
          {toast.action && !isProcessing && (
            <button type="button" onClick={() => { toast.action.onClick(); onDismiss(toast.id); }}
              className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-black">
              {toast.action.label}
            </button>
          )}
          {!isProcessing && (
            <button type="button" onClick={() => onDismiss(toast.id)}
              className="rounded-lg px-4 py-2 text-sm font-semibold text-white"
              style={{ backgroundColor: meta.button }}>
              OK
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function NotificationProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const timersRef = useRef(new Map());
  const recentRef = useRef(new Map());
  const sequenceRef = useRef(0);
  const flushingRef = useRef(false);

  const dismiss = useCallback((id) => {
    const timer = timersRef.current.get(id);
    if (timer) window.clearTimeout(timer);
    timersRef.current.delete(id);
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const flushQueue = useCallback(async () => {
    if (flushingRef.current || !localStorage.getItem('pims-token')) return;
    // Drop any transient error notices an older build queued before upload.
    const queue = readQueue().filter((item) => !isTransientNotice(item));
    if (!queue.length) { writeQueue([]); return; }
    flushingRef.current = true;
    const remaining = [];
    try {
      for (let index = 0; index < queue.length; index += 1) {
        const item = queue[index];
        try {
          await api('/notifications', {
            method: 'POST',
            body: JSON.stringify(item),
            suppressGlobalError: true
          });
        } catch (error) {
          // A role without notification access cannot persist this notice.
          // Dropping it avoids an endless 403 retry loop.
          if (error.status === 403) continue;
          if (shouldRetryPersistence(error)) {
            remaining.push(...queue.slice(index));
            break;
          }
        }
      }
    } finally {
      writeQueue(remaining);
      flushingRef.current = false;
    }
  }, []);

  const persist = useCallback(async (payload) => {
    if (!localStorage.getItem('pims-token')) return;
    try {
      await api('/notifications', {
        method: 'POST',
        body: JSON.stringify(payload),
        suppressGlobalError: true
      });
    } catch (error) {
      if (!shouldRetryPersistence(error)) return;
      const queue = readQueue();
      const duplicate = queue.some((item) => item.dedupeKey && item.dedupeKey === payload.dedupeKey);
      if (!duplicate) queue.push(payload);
      writeQueue(queue.slice(-25));
    }
  }, []);

  const notify = useCallback((input = {}) => {
    const type = normalizeType(input.type);
    const title = String(input.title || TYPE_META[type].label).slice(0, 180);
    const message = String(input.message || input.body || '').trim().slice(0, 700);
    if (!message) return null;
    const dedupeKey = input.dedupeKey ? String(input.dedupeKey).slice(0, 191) : null;
    const now = Date.now();
    if (dedupeKey) {
      const recent = Number(recentRef.current.get(dedupeKey) || 0);
      if (recent && now - recent < DEDUPE_WINDOW_MS) return null;
      recentRef.current.set(dedupeKey, now);
    }
    const id = input.id || `toast-${++sequenceRef.current}`;
    const toast = {
      id, type, title, message,
      module: input.module || '',
      recommendedAction: input.recommendedAction || '',
      action: input.action || null,
      persistent: input.persistent === undefined ? (type === 'error' || type === 'warning') : Boolean(input.persistent),
      timeLabel: new Date().toLocaleString([], {
        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
      })
    };
    setToasts((current) => {
      const withoutSame = current.filter((item) => item.id !== id);
      return [...withoutSame.slice(-(MAX_VISIBLE_TOASTS - 1)), toast];
    });
    const existingTimer = timersRef.current.get(id);
    if (existingTimer) window.clearTimeout(existingTimer);
    if (!toast.persistent && type !== 'processing') {
      const duration = type === 'success' ? 4000 : type === 'information' ? 4500 : 6500;
      timersRef.current.set(id, window.setTimeout(() => dismiss(id), duration));
    }
    if (input.persist && type !== 'processing') {
      void persist({
        type, title, message,
        module: toast.module || undefined,
        relatedRecordId: input.relatedRecordId || undefined,
        actionUrl: input.actionUrl || undefined,
        recommendedAction: toast.recommendedAction || undefined,
        dedupeKey: dedupeKey || `client:${type}:${title}:${message}`
      });
    }
    return id;
  }, [dismiss, persist]);

  useEffect(() => {
    setApiErrorHandler((error) => {
      const path = String(error?.path || '');
      if (path.startsWith('/auth/')) return;
      const status = Number(error?.status) || 0;
      const offline = status === 0 || status === 408;
      const title = offline ? 'Connection problem'
        : status === 403 || status === 401 ? 'Access denied'
          : status >= 500 ? 'Operation failed'
            : 'Action required';
      const raw = String(error?.message || '').trim();
      const message = raw || (offline
        ? 'Cannot reach the server. Check your connection and try again.'
        : status >= 500
          ? 'The operation could not be completed. Please try again. If the problem continues, contact an administrator.'
          : 'The action could not be completed. Please review the information and try again.');
      const recommendedAction = offline
        ? 'Check your internet or server connection, then try again.'
        : status === 401 || status === 403
          ? 'Make sure you are signed in with the correct role and have permission for this action.'
          : status >= 500
            ? 'Try again. If it keeps failing, contact an administrator.'
            : 'Correct the highlighted information or the reason shown above, then try again.';
      notify({
        type: status >= 400 && status < 500 && status !== 401 && status !== 403 ? 'warning' : 'error',
        title: status >= 400 && status < 500 && status !== 401 && status !== 403 && status !== 408 ? 'Action could not be completed' : title,
        message,
        module: moduleFromPath(path),
        recommendedAction,
        dedupeKey: `api:${error?.method || 'GET'}:${path}:${status}:${message}`,
        // Connection and request errors are transient: show them as toasts only.
        // Saving them would replay stale 'Connection problem' notices forever.
        persist: false,
        persistent: true
      });
    });
    setApiSuccessHandler((path) => {
      const marker = `:${String(path || '')}:`;
      for (const key of recentRef.current.keys()) {
        if (key.includes(marker)) recentRef.current.delete(key);
      }
      void flushQueue();
    });
    const onOnline = () => { void flushQueue(); };
    window.addEventListener('online', onOnline);
    return () => {
      setApiErrorHandler(null);
      setApiSuccessHandler(null);
      window.removeEventListener('online', onOnline);
      for (const timer of timersRef.current.values()) window.clearTimeout(timer);
      timersRef.current.clear();
    };
  }, [flushQueue, notify]);

  const run = useCallback(async (operation, options = {}) => {
    const processingId = options.processing ? notify({
      id: options.processingId,
      type: 'processing',
      title: options.processingTitle || 'Processing',
      message: options.processing,
      module: options.module,
      persistent: true
    }) : null;
    try {
      const result = await operation();
      if (processingId) dismiss(processingId);
      if (options.success) {
        notify({
          type: 'success',
          title: options.successTitle || 'Success',
          message: typeof options.success === 'function' ? options.success(result) : options.success,
          module: options.module
        });
      }
      return result;
    } catch (error) {
      if (processingId) dismiss(processingId);
      if (!error?.reported) {
        const message = String(error?.message || 'The operation could not be completed.');
        notify({
          type: 'error',
          title: options.errorTitle || 'Operation failed',
          message,
          module: options.module,
          recommendedAction: options.errorAction || 'Check the reason shown above, correct it, then try again.',
          dedupeKey: options.dedupeKey,
          action: options.retry ? { label: 'Retry', onClick: options.retry } : null,
          persistent: true
        });
      }
      throw error;
    }
  }, [dismiss, notify]);

  const value = useMemo(() => ({ notify, dismiss, run, flushQueue, toasts }), [notify, dismiss, run, flushQueue, toasts]);

  return <NotificationContext.Provider value={value}>
    {children}
    <FeedbackViewport toasts={toasts} onDismiss={dismiss} />
  </NotificationContext.Provider>;
}

export function useNotifications() {
  const context = useContext(NotificationContext);
  if (!context) return { notify: () => null, dismiss: () => {}, run: (operation) => operation(), flushQueue: async () => {}, toasts: [] };
  return context;
}
