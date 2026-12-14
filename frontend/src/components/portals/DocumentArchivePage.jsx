import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, CalendarDays, ChevronRight, Download, Eye, FileSearch,
  FolderArchive, Inbox, Plus, Printer, Search, Send, Share2, Trash2, X
} from 'lucide-react';
import Modal from '../ui/Modal.jsx';
import PrintButton from '../ui/PrintButton.jsx';
import { api } from '../../services/api.js';
import { downloadBinary, previewBinary } from '../../utils/attachments.js';
import { dateTimeLabel } from '../../utils/format.js';
import { rolesForUser } from '../../utils/access.js';
import RecordDocument from '../documents/RecordDocument.jsx';
import ArchiveDocumentForm, { archiveFormTypeForSource } from './ArchiveDocumentForm.jsx';
import DocumentShareModal from './DocumentShareModal.jsx';
import DocumentSharesModal from './DocumentSharesModal.jsx';
import { EmptyState, ErrorState, LoadingState, TableScroll, secondaryButtonClass } from './PortalUi.jsx';

const MONTH_FALLBACK = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

function periodLabel(year, monthName) {
  return monthName ? `${monthName} ${year}` : String(year || '');
}

function dayLabel(entry) {
  if (!entry) return '';
  const date = new Date(`${entry.date || `${entry.year}-${String(entry.month).padStart(2, '0')}-${String(entry.day).padStart(2, '0')}`}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return String(entry.day || '');
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC'
  }).format(date);
}

function documentKey(row) {
  return `${row.sourceKey}:${row.recordId}`;
}

function documentDateParts(row) {
  const date = new Date(row.createdAt);
  if (Number.isNaN(date.getTime())) return null;
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 };
}

function SelectAllCheckbox({ checked, indeterminate, onChange, label }) {
  const ref = useRef(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = Boolean(indeterminate);
  }, [indeterminate]);
  return <input ref={ref} type="checkbox" checked={checked} onChange={onChange} aria-label={label} />;
}

function YearCard({ entry, onOpen, onSelectAll, onDelete, selectBusy, deleteBusy }) {
  return <div className="flex min-h-40 flex-col justify-between rounded-xl border border-brand bg-white transition-colors hover:bg-hover">
    <button type="button" onClick={() => onOpen(entry.year)}
      className="flex flex-1 flex-col justify-between p-5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">
      <span className="flex items-start justify-between gap-3">
        <span className="display-font text-3xl font-extrabold tracking-tight text-black">{entry.year}</span>
        <FolderArchive size={22} className="shrink-0 text-black" aria-hidden="true" />
      </span>
      <span className="mt-6 block">
        <span className="block text-xs font-bold text-black">
          {entry.total} document{entry.total === 1 ? '' : 's'} archived
        </span>
        <span className="mt-1 block text-[11px] text-black">
          {entry.monthsWithDocuments || 0} month{entry.monthsWithDocuments === 1 ? '' : 's'} with documents
          {entry.current ? ' · current year' : ''}
        </span>
        <span className="mt-3 inline-flex items-center gap-1 text-[11px] font-bold text-black">
          Open year archive <ChevronRight size={13} />
        </span>
      </span>
    </button>
    {(onSelectAll || onDelete) && <div className="flex flex-wrap items-center justify-between gap-2 border-t border-subtle px-5 py-2">
      {onSelectAll ? <button type="button" disabled={selectBusy || !entry.total} onClick={() => onSelectAll(entry.year)}
        title="Select All Documents in This Year"
        className="text-[10px] font-bold text-black hover:underline disabled:opacity-40">
        Select All in Year
      </button> : <span />}
      {onDelete ? <button type="button" disabled={deleteBusy} onClick={() => onDelete(entry.year)}
        className="inline-flex items-center gap-1 text-[10px] font-bold text-black hover:underline disabled:opacity-40">
        <Trash2 size={11} />Delete Year
      </button> : null}
    </div>}
  </div>;
}

function MonthCard({ entry, onOpen, onSelectAll, selectBusy }) {
  return <div className="flex min-h-32 flex-col justify-between rounded-xl border border-brand bg-white transition-colors hover:bg-hover">
    <button type="button" onClick={() => onOpen(entry.month)}
      className="flex flex-1 flex-col justify-between p-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">
      <span className="flex items-start justify-between gap-2">
        <span>
          <span className="block text-sm font-extrabold text-black">{entry.name} {entry.year}</span>
          <span className="mt-1 block text-[11px] text-black">
            {entry.total ? `${entry.total} document${entry.total === 1 ? '' : 's'}` : '0 documents · No documents available'}
          </span>
        </span>
        <CalendarDays size={18} className="shrink-0 text-black" aria-hidden="true" />
      </span>
      <span className="mt-4 inline-flex items-center gap-1 text-[10px] font-bold text-black">
        {entry.total ? 'Open month' : 'View empty month'} <ChevronRight size={12} />
      </span>
    </button>
    {onSelectAll && <div className="flex items-center justify-between gap-2 border-t border-subtle px-4 py-2">
      <button type="button" disabled={selectBusy || !entry.total} onClick={() => onSelectAll(entry)}
        title="Select All in Month"
        className="text-[10px] font-bold text-black hover:underline disabled:opacity-40">
        Select All in Month
      </button>
      <span className="text-[10px] text-black">{entry.total}</span>
    </div>}
  </div>;
}

function DayCard({ entry, onOpen, onSelectAll, selectBusy }) {
  return <div className="flex min-h-28 flex-col justify-between rounded-xl border border-brand bg-white transition-colors hover:bg-hover">
    <button type="button" onClick={() => onOpen(entry.day)}
      className="flex flex-1 flex-col justify-between p-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">
      <span className="flex items-start justify-between gap-2">
        <span>
          <span className="block text-sm font-extrabold text-black">{dayLabel(entry)}</span>
          <span className="mt-1 block text-[11px] text-black">
            {entry.total} document{entry.total === 1 ? '' : 's'}
          </span>
        </span>
        <CalendarDays size={18} className="shrink-0 text-black" aria-hidden="true" />
      </span>
      <span className="mt-4 inline-flex items-center gap-1 text-[10px] font-bold text-black">
        Open day <ChevronRight size={12} />
      </span>
    </button>
    {onSelectAll && <div className="flex items-center justify-between gap-2 border-t border-subtle px-4 py-2">
      <button type="button" disabled={selectBusy || !entry.total} onClick={() => onSelectAll(entry)}
        className="text-[10px] font-bold text-black hover:underline disabled:opacity-40">
        Select All in Day
      </button>
      <span className="text-[10px] text-black">{entry.total}</span>
    </div>}
  </div>;
}

function SelectionBar({
  selected, onClear, onShare, onRemoveMonth, onRemoveYear
}) {
  const values = [...selected.values()];
  const byYear = new Map();
  const byMonth = new Map();
  for (const row of values) {
    const parts = documentDateParts(row);
    if (!parts) continue;
    byYear.set(parts.year, (byYear.get(parts.year) || 0) + 1);
    const key = `${parts.year}-${parts.month}`;
    const current = byMonth.get(key) || { year: parts.year, month: parts.month, count: 0 };
    current.count += 1;
    byMonth.set(key, current);
  }
  return <section className="no-print border border-brand bg-white p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <strong className="text-xs text-black">
        {values.length} document{values.length === 1 ? '' : 's'} selected
      </strong>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={onClear} className={secondaryButtonClass()}>Clear Selection</button>
        <button type="button" disabled={!values.length} onClick={onShare}
          className="inline-flex items-center gap-1.5 border border-brand bg-brand px-3 py-1.5 text-[11px] font-bold text-black hover:bg-accent-tint disabled:opacity-40">
          <Share2 size={13} />Share Selected Documents
        </button>
      </div>
    </div>
    {(byYear.size > 0 || byMonth.size > 0) && <div className="mt-2 flex flex-wrap gap-1.5">
      {[...byYear.entries()].map(([year, count]) => <button key={`year-${year}`} type="button" onClick={() => onRemoveYear(year)}
        className="inline-flex items-center gap-1 rounded-full border border-brand bg-white px-2.5 py-1 text-[10px] font-bold text-black hover:bg-hover">
        {year} · {count} <X size={10} />
      </button>)}
      {[...byMonth.entries()].map(([key, entry]) => <button key={`month-${key}`} type="button" onClick={() => onRemoveMonth(key)}
        className="inline-flex items-center gap-1 rounded-full border border-brand bg-white px-2.5 py-1 text-[10px] font-bold text-black hover:bg-hover">
        {MONTH_FALLBACK[entry.month - 1]} {entry.year} · {entry.count} <X size={10} />
      </button>)}
    </div>}
  </section>;
}

export default function DocumentArchivePage({ portal = 'admin', query = {}, user }) {
  const [years, setYears] = useState([]);
  const [yearsLoading, setYearsLoading] = useState(true);
  const [yearsError, setYearsError] = useState('');
  const [selectedYear, setSelectedYear] = useState(null);
  const [months, setMonths] = useState([]);
  const [monthsLoading, setMonthsLoading] = useState(false);
  const [monthsError, setMonthsError] = useState('');
  const [selectedMonth, setSelectedMonth] = useState(null);
  const [days, setDays] = useState([]);
  const [daysLoading, setDaysLoading] = useState(false);
  const [daysError, setDaysError] = useState('');
  const [selectedDay, setSelectedDay] = useState(null);
  const [listing, setListing] = useState(null);
  const [listingLoading, setListingLoading] = useState(false);
  const [listingError, setListingError] = useState('');
  const [filters, setFilters] = useState({
    search: '', category: '', department: '', createdBy: '', status: '', page: 1
  });
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [detailTab, setDetailTab] = useState('document');
  const [autoPrint, setAutoPrint] = useState(false);
  const [downloadBusy, setDownloadBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [selectedDocuments, setSelectedDocuments] = useState(() => new Map());
  const [bulkBusy, setBulkBusy] = useState('');
  const [shareOpen, setShareOpen] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [sharesBox, setSharesBox] = useState(null);
  const [initialShareId, setInitialShareId] = useState(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiveSeed, setArchiveSeed] = useState(null);
  const [yearDialog, setYearDialog] = useState(null);
  const [yearInput, setYearInput] = useState('');
  const [yearError, setYearError] = useState('');
  const [yearBusy, setYearBusy] = useState(false);

  const canShare = useMemo(() => rolesForUser(user).some((role) => ['finance', 'admin'].includes(role)), [user]);
  const canManageYears = useMemo(() => rolesForUser(user).includes('admin'), [user]);

  const loadYears = useCallback(async () => {
    setYearsLoading(true);
    setYearsError('');
    try {
      const response = await api('/documents/archive/years');
      setYears(response.years || []);
    } catch (exception) {
      setYearsError(exception.message || 'The document archive could not be loaded.');
    } finally {
      setYearsLoading(false);
    }
  }, []);

  useEffect(() => { void loadYears(); }, [loadYears]);

  useEffect(() => {
    if (!feedback) return undefined;
    const timer = window.setTimeout(() => setFeedback(null), feedback.type === 'error' ? 8000 : 5000);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  useEffect(() => {
    const year = Number(query.year);
    const month = Number(query.month);
    const day = Number(query.day);
    if (!Number.isInteger(year) || year < 1900) return;
    setSelectedYear(year);
    if (Number.isInteger(month) && month >= 1 && month <= 12) setSelectedMonth(month);
    if (Number.isInteger(day) && day >= 1 && day <= 31) setSelectedDay(day);
  }, [query.year, query.month, query.day]);

  useEffect(() => {
    if (!query.shared) return;
    setSharesBox('received');
    setInitialShareId(query.shared);
  }, [query.shared]);

  useEffect(() => {
    if (!selectedYear) { setMonths([]); return undefined; }
    let active = true;
    setMonthsLoading(true);
    setMonthsError('');
    api(`/documents/archive/years/${selectedYear}/months`)
      .then((response) => { if (active) setMonths(response.months || []); })
      .catch((exception) => { if (active) setMonthsError(exception.message || 'The monthly archive could not be loaded.'); })
      .finally(() => { if (active) setMonthsLoading(false); });
    return () => { active = false; };
  }, [selectedYear]);

  useEffect(() => {
    if (!selectedYear || !selectedMonth) { setDays([]); return undefined; }
    let active = true;
    setDaysLoading(true);
    setDaysError('');
    api(`/documents/archive/years/${selectedYear}/months/${selectedMonth}/days`)
      .then((response) => { if (active) setDays(response.days || []); })
      .catch((exception) => { if (active) setDaysError(exception.message || 'The daily archive could not be loaded.'); })
      .finally(() => { if (active) setDaysLoading(false); });
    return () => { active = false; };
  }, [selectedYear, selectedMonth]);

  useEffect(() => {
    if (!selectedYear || !selectedMonth || !selectedDay) { setListing(null); return undefined; }
    let active = true;
    const timer = window.setTimeout(() => {
      setListingLoading(true);
      setListingError('');
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(filters)) {
        if (value !== '' && value !== null && value !== undefined) params.set(key, String(value));
      }
      api(`/documents/archive/years/${selectedYear}/months/${selectedMonth}/days/${selectedDay}/documents?${params}`)
        .then((response) => { if (active) setListing(response); })
        .catch((exception) => { if (active) setListingError(exception.message || 'The documents for this day could not be loaded.'); })
        .finally(() => { if (active) setListingLoading(false); });
    }, 250);
    return () => { active = false; window.clearTimeout(timer); };
  }, [selectedYear, selectedMonth, selectedDay, filters]);

  useEffect(() => {
    if (!autoPrint || !detail) return;
    setAutoPrint(false);
    const timer = window.setTimeout(() => window.print(), 150);
    return () => window.clearTimeout(timer);
  }, [autoPrint, detail]);

  const monthName = useMemo(
    () => months.find((entry) => entry.month === selectedMonth)?.name || MONTH_FALLBACK[selectedMonth - 1] || '',
    [months, selectedMonth]
  );
  const selectedDayEntry = useMemo(
    () => days.find((entry) => entry.day === selectedDay)
      || { day: selectedDay, month: selectedMonth, year: selectedYear },
    [days, selectedDay, selectedMonth, selectedYear]
  );

  function showFeedback(type, message) {
    setFeedback({ type, message });
  }

  function openYear(year) {
    setSelectedYear(year);
    setSelectedMonth(null);
    setSelectedDay(null);
    setFilters({ search: '', category: '', department: '', createdBy: '', status: '', page: 1 });
    setNotice('');
  }

  function openMonth(month) {
    setSelectedMonth(month);
    setSelectedDay(null);
    setFilters({ search: '', category: '', department: '', createdBy: '', status: '', page: 1 });
    setNotice('');
  }

  function openDay(day) {
    setSelectedDay(day);
    setFilters({ search: '', category: '', department: '', createdBy: '', status: '', page: 1 });
    setNotice('');
  }

  function openArchiveForm(seed = null) {
    setArchiveSeed(seed);
    setArchiveOpen(true);
  }

  function canArchiveRow(row) {
    return row.sourceKey !== 'archivedDocument'
      && Boolean(archiveFormTypeForSource(row.sourceKey, row.documentType));
  }

  function setFilter(key, value) {
    setFilters((current) => ({ ...current, [key]: value, page: 1 }));
  }

  function selectDocuments(rows) {
    if (!rows?.length) return;
    setSelectedDocuments((current) => {
      const next = new Map(current);
      for (const row of rows) next.set(documentKey(row), row);
      return next;
    });
  }

  function removeDocuments(keys) {
    setSelectedDocuments((current) => {
      const next = new Map(current);
      for (const key of keys) next.delete(key);
      return next;
    });
  }

  function toggleDocument(row) {
    if (selectedDocuments.has(documentKey(row))) removeDocuments([documentKey(row)]);
    else selectDocuments([row]);
  }

  function removeMonth(yearMonthKey) {
    const [year, month] = yearMonthKey.split('-').map(Number);
    const keys = [...selectedDocuments.values()].filter((row) => {
      const parts = documentDateParts(row);
      return parts?.year === year && parts?.month === month;
    }).map(documentKey);
    removeDocuments(keys);
  }

  function removeYear(year) {
    const keys = [...selectedDocuments.values()].filter((row) => documentDateParts(row)?.year === year).map(documentKey);
    removeDocuments(keys);
  }

  async function selectAllInMonth(entry) {
    setBulkBusy(`month-${entry.year}-${entry.month}`);
    setNotice('');
    try {
      const response = await api(`/documents/archive/years/${entry.year}/months/${entry.month}/selection`);
      selectDocuments(response.documents || []);
      setNotice(`${response.total || 0} document${response.total === 1 ? '' : 's'} selected from ${entry.name} ${entry.year}.`);
    } catch (exception) {
      showFeedback('error', exception.message || 'The documents in this month could not be selected.');
    } finally {
      setBulkBusy('');
    }
  }

  async function selectAllInDay(entry) {
    setBulkBusy(`day-${entry.year}-${entry.month}-${entry.day}`);
    setNotice('');
    try {
      const response = await api(`/documents/archive/years/${entry.year}/months/${entry.month}/days/${entry.day}/selection`);
      selectDocuments(response.documents || []);
      setNotice(`${response.total || 0} document${response.total === 1 ? '' : 's'} selected from ${dayLabel(entry)}.`);
    } catch (exception) {
      showFeedback('error', exception.message || 'The documents for this day could not be selected.');
    } finally {
      setBulkBusy('');
    }
  }

  async function selectAllInYear(year) {
    setBulkBusy(`year-${year}`);
    setNotice('');
    try {
      const response = await api(`/documents/archive/years/${year}/selection`);
      selectDocuments(response.documents || []);
      setNotice(`${response.total || 0} document${response.total === 1 ? '' : 's'} selected from ${year}.`);
    } catch (exception) {
      showFeedback('error', exception.message || 'The documents in this year could not be selected.');
    } finally {
      setBulkBusy('');
    }
  }

  function openCreateYear() {
    if (!canManageYears) return;
    setYearDialog({ mode: 'create' });
    setYearInput(String(new Date().getUTCFullYear() + 1));
    setYearError('');
  }

  function openDeleteYear(year) {
    if (!canManageYears) return;
    setYearDialog({ mode: 'delete', year });
    setYearInput(String(year));
    setYearError('');
  }

  async function submitYearAction() {
    if (!yearDialog) return;
    const year = Number(yearInput);
    if (!Number.isInteger(year) || year < 1900 || year > 9999) {
      setYearError('Enter a valid four-digit year between 1900 and 9999.');
      return;
    }
    const mode = yearDialog.mode;
    setYearBusy(true);
    setYearError('');
    try {
      if (mode === 'create') {
        await api('/documents/archive/years', { method: 'POST', body: JSON.stringify({ year }) });
        showFeedback('success', `Archive year ${year} was created. It has no months until documents are filed under it.`);
      } else {
        await api(`/documents/archive/years/${year}`, { method: 'DELETE' });
        showFeedback('success', `Empty archive year ${year} was deleted.`);
        if (Number(selectedYear) === year) {
          setSelectedYear(null);
          setSelectedMonth(null);
          setSelectedDay(null);
        }
      }
      setYearDialog(null);
      await loadYears();
    } catch (exception) {
      const message = exception.message || `The archive year could not be ${mode === 'create' ? 'created' : 'deleted'}.`;
      setYearError(message);
      showFeedback('error', message);
    } finally {
      setYearBusy(false);
    }
  }

  async function openDetail(row, tab = 'document', print = false) {
    setDetail(null);
    setDetailError('');
    setDetailLoading(true);
    setDetailTab(tab);
    setAutoPrint(print);
    try {
      const response = await api(`/documents/archive/documents/${row.sourceKey}/${row.recordId}`);
      setDetail(response);
    } catch (exception) {
      setDetailError(exception.message || 'The document could not be opened.');
      setAutoPrint(false);
    } finally {
      setDetailLoading(false);
    }
  }

  async function download(row) {
    setDownloadBusy(`${row.sourceKey}-${row.recordId}`);
    setNotice('');
    try {
      await downloadBinary(
        `/documents/archive/documents/${row.sourceKey}/${row.recordId}/pdf`,
        `${row.reference || 'document'}.pdf`
      );
      setNotice(`Downloaded ${row.reference || 'document'}.pdf`);
    } catch (exception) {
      showFeedback('error', exception.message || 'The document could not be downloaded.');
    } finally {
      setDownloadBusy('');
    }
  }

  function handleShared(result) {
    setSelectedDocuments(new Map());
    showFeedback('success', `${result.documentCount || 0} document${result.documentCount === 1 ? '' : 's'} shared with ${result.recipient?.name || 'the recipient'}.`);
  }

  const documentRows = listing?.documents || [];
  const documentFilters = listing?.filters || { categories: [], departments: [], creators: [], statuses: [] };
  const totalPages = Math.max(1, Math.ceil((listing?.total || 0) / (listing?.pageSize || 25)));
  const pageKeys = documentRows.map(documentKey);
  const selectedOnPage = pageKeys.filter((key) => selectedDocuments.has(key)).length;
  const allPageSelected = pageKeys.length > 0 && selectedOnPage === pageKeys.length;
  const somePageSelected = selectedOnPage > 0 && !allPageSelected;

  function togglePage() {
    if (allPageSelected) removeDocuments(pageKeys);
    else selectDocuments(documentRows);
  }

  const archiveAction = <button type="button" onClick={() => openArchiveForm()}
    className="inline-flex items-center gap-1.5 border border-brand bg-white px-3 py-1.5 text-[11px] font-bold text-black hover:bg-hover">
    <Plus size={13} />Archive Document
  </button>;

  const sharedActions = <div className="flex flex-wrap gap-2">
    {archiveAction}
    <button type="button" onClick={() => { setSharesBox('received'); setInitialShareId(null); }}
      className={secondaryButtonClass()}>
      <Inbox size={13} />Shared with me
    </button>
    {canShare && <button type="button" onClick={() => { setSharesBox('sent'); setInitialShareId(null); }}
      className={secondaryButtonClass()}>
      <Send size={13} />Shared by me
    </button>}
  </div>;

  const feedbackNode = feedback ? <div role={feedback.type === 'error' ? 'alert' : 'status'}
    className={`fixed left-1/2 top-6 z-[200] w-[min(92vw,520px)] -translate-x-1/2 border px-5 py-3 text-center text-xs font-bold shadow-lg ${feedback.type === 'error'
      ? 'border-red-300 bg-red-50 text-black' : 'border-brand bg-white text-black'}`}>
    {feedback.message}
  </div> : null;

  const selectionNode = canShare && selectedDocuments.size > 0
    ? <SelectionBar selected={selectedDocuments} onClear={() => setSelectedDocuments(new Map())}
      onShare={() => setShareOpen(true)} onRemoveMonth={removeMonth} onRemoveYear={removeYear} />
    : null;

  const yearDialogNode = yearDialog ? <Modal
    title={yearDialog.mode === 'create' ? 'Create archive year' : `Delete archive year ${yearDialog.year}`}
    onClose={() => { if (!yearBusy) { setYearDialog(null); setYearError(''); } }}>
    <div className="space-y-4 text-xs text-black">
      {yearDialog.mode === 'create' ? <>
        <p className="leading-5">
          Register a year in the Document Archive. Months and days are created only when documents
          actually exist for those dates.
        </p>
        <label className="block text-[10px] font-bold text-black">Year
          <input type="number" min="1900" max="9999" step="1" value={yearInput}
            onChange={(event) => setYearInput(event.target.value)} className="field mt-1 w-full" autoFocus />
        </label>
      </> : <>
        <p className="leading-5">
          Delete the empty year <strong>{yearDialog.year}</strong>? This removes only the year entry.
          Archived documents are never deleted by this action.
        </p>
        <p className="border border-brand bg-white px-3 py-2 leading-5">
          If the year contains documents, deletion is blocked until those documents are safely handled.
        </p>
      </>}
      {yearError && <p role="alert" className="border border-red-300 bg-red-50 px-3 py-2 font-semibold text-black">{yearError}</p>}
      <div className="flex flex-wrap justify-end gap-2 border-t border-subtle pt-3">
        <button type="button" disabled={yearBusy} onClick={() => { setYearDialog(null); setYearError(''); }}
          className={secondaryButtonClass('disabled:opacity-40')}>Cancel</button>
        <button type="button" disabled={yearBusy} onClick={submitYearAction}
          className={yearDialog.mode === 'create'
            ? 'inline-flex items-center gap-1.5 border border-brand bg-brand px-3 py-1.5 text-[11px] font-bold text-black hover:bg-accent-tint disabled:opacity-40'
            : 'inline-flex items-center gap-1.5 border border-brand bg-white px-3 py-1.5 text-[11px] font-bold text-black hover:bg-hover disabled:opacity-40'}>
          {yearBusy ? 'Saving…' : yearDialog.mode === 'create' ? 'Create Year' : 'Confirm Delete'}
        </button>
      </div>
    </div>
  </Modal> : null;

  const detailNode = (detailLoading || detail || detailError) ? <Modal
    title={detail?.document?.reference ? `Archived document details · ${detail.document.reference}` : 'Archived document details'} size="xl"
    onClose={() => { setDetail(null); setDetailError(''); }}>
    {detailLoading ? <LoadingState label="Loading document…" />
      : detailError ? <ErrorState message={detailError} />
        : detail ? <>
          <div className="no-print mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-subtle pb-3">
            <div className="flex gap-1">
              {[['document', 'Document'], ['details', 'Details']].map(([key, label]) =>
                <button key={key} type="button" onClick={() => setDetailTab(key)}
                  className={`px-3 py-1.5 text-[11px] font-bold ${detailTab === key ? 'border-b-2 border-brand text-black' : 'text-black hover:bg-hover'}`}>
                  {label}
                </button>)}
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => { setDetail(null); setDetailError(''); openArchiveForm(detail.document); }}
                className={secondaryButtonClass()}>
                <Plus size={14} />Archive Document
              </button>
              <PrintButton label="Print" />
              <button type="button" onClick={() => download(detail.document)}
                disabled={downloadBusy === `${detail.document.sourceKey}-${detail.document.recordId}`}
                className={secondaryButtonClass('disabled:opacity-50')}>
                <Download size={14} />{downloadBusy === `${detail.document.sourceKey}-${detail.document.recordId}` ? 'Preparing…' : 'Download PDF'}
              </button>
            </div>
          </div>
          {detailTab === 'document'
            ? <RecordDocument document={detail.official} />
            : <div className="space-y-4">
              <section className="border border-brand bg-white">
                <h3 className="border-b border-subtle px-4 py-3 text-xs font-extrabold uppercase tracking-wide text-black">Document details</h3>
                <dl className="grid gap-x-6 gap-y-3 p-4 text-xs sm:grid-cols-2">
                  {[
                    ['Reference', detail.document.reference],
                    ['Title', detail.document.title],
                    ['Document type', detail.document.documentType],
                    ['Category', detail.document.category],
                    ['Department', detail.document.department],
                    ['Created by', detail.document.createdBy],
                    ['Creation date', dateTimeLabel(detail.document.createdAt)],
                    ['Status', detail.document.status],
                    ...(detail.related ? [['Linked procurement record', detail.related.reference || `${detail.related.sourceKey} #${detail.related.recordId}`]] : [])
                  ].map(([label, value]) => <div key={label}>
                    <dt className="text-[10px] font-bold uppercase tracking-wide text-black">{label}</dt>
                    <dd className="mt-1 font-semibold text-black">{value || '—'}</dd>
                  </div>)}
                </dl>
                {detail.related && <div className="no-print flex flex-wrap items-center justify-between gap-2 border-t border-subtle px-4 py-3">
                  <p className="text-[10px] text-black">
                    The linked procurement record keeps its original document and workflow history. This archive entry refers to it without a copy.
                  </p>
                  <button type="button" onClick={() => openDetail(detail.related, 'document')} className={secondaryButtonClass()}>
                    <FileSearch size={13} />Open linked record
                  </button>
                </div>}
              </section>
              {detail.attachments?.length > 0 && <section className="border border-brand bg-white">
                <h3 className="border-b border-subtle px-4 py-3 text-xs font-extrabold uppercase tracking-wide text-black">Supporting attachments</h3>
                <ul className="divide-y divide-subtle">
                  {detail.attachments.map((attachment) => {
                    const path = `/documents/archive/archived-documents/${detail.document.recordId}/attachments/${attachment.id}`;
                    return <li key={attachment.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
                      <span className="min-w-0">
                        <span className="block truncate font-bold text-black">{attachment.fileName}</span>
                        <span className="block text-[10px] text-black">{attachment.mimeType} · {Math.max(1, Math.round((Number(attachment.fileSize) || 0) / 1024))} KB</span>
                      </span>
                      <span className="flex gap-2">
                        <button type="button" onClick={() => previewBinary(path, attachment.fileName).catch((exception) => showFeedback('error', exception.message))}
                          className={secondaryButtonClass()}>Preview</button>
                        <button type="button" onClick={() => downloadBinary(path, attachment.fileName).catch((exception) => showFeedback('error', exception.message))}
                          className={secondaryButtonClass()}>Download</button>
                      </span>
                    </li>;
                  })}
                </ul>
              </section>}
              {detail.activity?.length > 0 && <section className="border border-brand bg-white">
                <h3 className="border-b border-subtle px-4 py-3 text-xs font-extrabold uppercase tracking-wide text-black">Activity history</h3>
                <TableScroll minWidth={600}>
                  <table className="official-table">
                    <thead><tr>{Object.keys(detail.activity[0]).map((column) => <th key={column}>{column}</th>)}</tr></thead>
                    <tbody>{detail.activity.map((entry, index) => <tr key={index}>
                      {Object.keys(detail.activity[0]).map((column) => <td key={column}>{String(entry[column] ?? '') || '—'}</td>)}
                    </tr>)}</tbody>
                  </table>
                </TableScroll>
              </section>}
            </div>}
        </> : null}
  </Modal> : null;

  const shareNode = shareOpen ? <DocumentShareModal documents={[...selectedDocuments.values()]}
    onClose={() => setShareOpen(false)} onShared={handleShared}
    onError={(message) => showFeedback('error', message)} /> : null;

  const archiveNode = archiveOpen ? <ArchiveDocumentForm user={user} initialDocument={archiveSeed}
    onClose={() => { setArchiveOpen(false); setArchiveSeed(null); }}
    onSaved={(result) => {
      showFeedback('success', `Document ${result.reference || ''} was archived under ${result.documentDate || 'its document date'}.`);
      void loadYears();
    }}
    onError={(message) => showFeedback('error', message)} /> : null;

  const sharesNode = sharesBox ? <DocumentSharesModal box={sharesBox} initialShareId={initialShareId}
    onClose={() => { setSharesBox(null); setInitialShareId(null); }}
    onOpenDocument={(item) => { setSharesBox(null); void openDetail(item, 'document'); }}
    onDownloadDocument={(item) => { void download(item); }} /> : null;

  let content = null;
  if (!selectedYear) {
    content = <>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[10px] font-extrabold uppercase tracking-[.14em] text-black">Document control</p>
          <h1 className="display-font mt-1 text-2xl font-extrabold tracking-tight text-black">Document Archive</h1>
          <p className="mt-2 max-w-3xl text-xs leading-5 text-black">
            Every stored business document is filed automatically under its creation year, month and day.
            Select a year to open the months that actually contain documents. Use Archive Document to file
            RFQs, purchase orders, supplier responses, recommendations and their supporting files.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canManageYears && <button type="button" onClick={openCreateYear}
            className="inline-flex items-center gap-1.5 border border-brand bg-brand px-3 py-1.5 text-[11px] font-bold text-black hover:bg-accent-tint">
            <Plus size={13} />Create Year
          </button>}
          {sharedActions}
        </div>
      </header>
      {selectionNode}
      {yearsLoading ? <LoadingState label="Loading archive years…" />
        : yearsError ? <ErrorState message={yearsError} onRetry={loadYears} />
          : years.length ? <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {years.map((entry) => <YearCard key={entry.year} entry={entry} onOpen={openYear}
              onSelectAll={canShare ? selectAllInYear : undefined}
              onDelete={canManageYears ? openDeleteYear : undefined}
              selectBusy={bulkBusy === `year-${entry.year}`}
              deleteBusy={yearBusy && yearDialog?.mode === 'delete' && Number(yearDialog?.year) === entry.year} />)}
          </div> : <EmptyState title="No archive years" description="Years appear automatically when documents are created, or an Administrator can register one." />}
    </>;
  } else if (!selectedMonth) {
    content = <>
      <button type="button" onClick={() => setSelectedYear(null)}
        className="inline-flex items-center gap-1.5 text-xs font-bold text-black hover:underline">
        <ArrowLeft size={14} />All archive years
      </button>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[10px] font-extrabold uppercase tracking-[.14em] text-black">Year archive</p>
          <h1 className="display-font mt-1 text-2xl font-extrabold tracking-tight text-black">{selectedYear}</h1>
          <p className="mt-2 text-xs leading-5 text-black">Months of {selectedYear} that contain documents. Empty months are not generated.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canShare && <button type="button" disabled={bulkBusy === `year-${selectedYear}`} onClick={() => selectAllInYear(selectedYear)}
            className={secondaryButtonClass('disabled:opacity-40')}>
            Select All in Year
          </button>}
          {canManageYears && <button type="button"
            onClick={() => openDeleteYear(selectedYear)}
            className={secondaryButtonClass()}>
            <Trash2 size={13} />Delete Year
          </button>}
          {sharedActions}
        </div>
      </header>
      {notice && <p role="status" className="rounded-lg border border-brand bg-white px-4 py-3 text-xs text-black">{notice}</p>}
      {selectionNode}
      {monthsLoading ? <LoadingState label="Loading monthly archive…" />
        : monthsError ? <ErrorState message={monthsError} onRetry={() => setSelectedYear(selectedYear)} />
          : months.length ? <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
            {months.map((entry) => <MonthCard key={entry.month} entry={entry} onOpen={openMonth}
              onSelectAll={canShare ? selectAllInMonth : undefined}
              selectBusy={bulkBusy === `month-${entry.year}-${entry.month}`} />)}
          </div> : <EmptyState title="No months available"
            description={`No documents have been filed under ${selectedYear} yet. Months appear only when documents exist.`} />}
    </>;
  } else if (!selectedDay) {
    content = <>
      <button type="button" onClick={() => { setSelectedMonth(null); setSelectedDay(null); }}
        className="inline-flex items-center gap-1.5 text-xs font-bold text-black hover:underline">
        <ArrowLeft size={14} />All months of {selectedYear}
      </button>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[10px] font-extrabold uppercase tracking-[.14em] text-black">Daily archive</p>
          <h1 className="display-font mt-1 text-2xl font-extrabold tracking-tight text-black">{periodLabel(selectedYear, monthName)}</h1>
          <p className="mt-2 text-xs leading-5 text-black">
            Days of {periodLabel(selectedYear, monthName)} that contain documents. Empty days are not generated.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canShare && <button type="button" disabled={bulkBusy === `month-${selectedYear}-${selectedMonth}`}
            onClick={() => selectAllInMonth({ year: selectedYear, month: selectedMonth, name: monthName })}
            className={secondaryButtonClass('disabled:opacity-40')}>
            Select All in Month
          </button>}
          {sharedActions}
        </div>
      </header>
      {notice && <p role="status" className="rounded-lg border border-brand bg-white px-4 py-3 text-xs text-black">{notice}</p>}
      {selectionNode}
      {daysLoading ? <LoadingState label="Loading daily archive…" />
        : daysError ? <ErrorState message={daysError} onRetry={() => setSelectedMonth(selectedMonth)} />
          : days.length ? <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
            {days.map((entry) => <DayCard key={entry.day} entry={entry} onOpen={openDay}
              onSelectAll={canShare ? selectAllInDay : undefined}
              selectBusy={bulkBusy === `day-${entry.year}-${entry.month}-${entry.day}`} />)}
          </div> : <EmptyState title="No days available"
            description={`No documents have been filed under ${periodLabel(selectedYear, monthName)}. Days appear only when documents exist.`} />}
    </>;
  } else {
    content = <>
      <button type="button" onClick={() => setSelectedDay(null)}
        className="inline-flex items-center gap-1.5 text-xs font-bold text-black hover:underline">
        <ArrowLeft size={14} />All days of {periodLabel(selectedYear, monthName)}
      </button>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[10px] font-extrabold uppercase tracking-[.14em] text-black">Day archive</p>
          <h1 className="display-font mt-1 text-2xl font-extrabold tracking-tight text-black">{dayLabel(selectedDayEntry)}</h1>
          <p className="mt-2 text-xs leading-5 text-black">
            {listing?.total ?? 0} document{listing?.total === 1 ? '' : 's'} created on {dayLabel(selectedDayEntry)}.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canShare && <button type="button" disabled={bulkBusy === `day-${selectedYear}-${selectedMonth}-${selectedDay}`}
            onClick={() => selectAllInDay(selectedDayEntry)}
            className={secondaryButtonClass('disabled:opacity-40')}>
            Select All in Day
          </button>}
          {canShare && <button type="button" disabled={bulkBusy === `month-${selectedYear}-${selectedMonth}`}
            onClick={() => selectAllInMonth({ year: selectedYear, month: selectedMonth, name: monthName })}
            className={secondaryButtonClass('disabled:opacity-40')}>
            Select All in Month
          </button>}
          {sharedActions}
        </div>
      </header>

      {notice && <p role="status" className="rounded-lg border border-brand bg-white px-4 py-3 text-xs text-black">{notice}</p>}
      {selectionNode}

      <div className="grid gap-2 border border-brand bg-white p-3 sm:grid-cols-2 xl:grid-cols-6">
        <label className="block text-[10px] font-bold text-black sm:col-span-2">Search documents
          <span className="relative mt-1 block">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-black" />
            <input value={filters.search} onChange={(event) => setFilter('search', event.target.value)}
              placeholder="Reference, title, department or creator" className="field pl-9" />
          </span>
        </label>
        <label className="block text-[10px] font-bold text-black">Document category
          <select value={filters.category} onChange={(event) => setFilter('category', event.target.value)} className="field mt-1">
            <option value="">All categories</option>
            {documentFilters.categories.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
        <label className="block text-[10px] font-bold text-black">Department
          <select value={filters.department} onChange={(event) => setFilter('department', event.target.value)} className="field mt-1">
            <option value="">All departments</option>
            {documentFilters.departments.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
        <label className="block text-[10px] font-bold text-black">Created by
          <select value={filters.createdBy} onChange={(event) => setFilter('createdBy', event.target.value)} className="field mt-1">
            <option value="">All creators</option>
            {documentFilters.creators.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
        <label className="block text-[10px] font-bold text-black">Status
          <select value={filters.status} onChange={(event) => setFilter('status', event.target.value)} className="field mt-1">
            <option value="">All statuses</option>
            {documentFilters.statuses.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
      </div>

      {listingLoading && !documentRows.length ? <LoadingState label="Loading documents for this day…" />
        : listingError ? <ErrorState message={listingError} onRetry={() => setFilters((current) => ({ ...current }))} />
          : <section className="overflow-hidden border border-brand bg-white">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-subtle px-4 py-3">
              <h2 className="text-xs font-extrabold uppercase tracking-wide text-black">Documents created on {dayLabel(selectedDayEntry)}</h2>
              <span className="text-[10px] font-bold text-black">{listing?.total ?? 0} result{listing?.total === 1 ? '' : 's'}</span>
            </div>
            {documentRows.length ? <TableScroll minWidth={canShare ? 1180 : 1120}>
              <table className="w-full text-left text-xs">
                <thead className="bg-white text-[10px] uppercase text-black">
                  <tr>
                    {canShare && <th className="w-10 px-3 py-3 font-bold">
                      <SelectAllCheckbox checked={allPageSelected} indeterminate={somePageSelected}
                        onChange={togglePage} label="Select All on This Page" />
                    </th>}
                    {['Document Reference', 'Document Title', 'Document Type', 'Department', 'Created By', 'Creation Date', 'Status', 'Actions'].map((heading) =>
                      <th key={heading} className="whitespace-nowrap px-3 py-3 font-bold">{heading}</th>)}
                  </tr>
                </thead>
                <tbody className="divide-y divide-subtle">
                  {documentRows.map((row) => <tr key={documentKey(row)} className="align-top">
                    {canShare && <td className="px-3 py-3">
                      <input type="checkbox" checked={selectedDocuments.has(documentKey(row))}
                        onChange={() => toggleDocument(row)}
                        aria-label={`Select Document ${row.reference || row.recordId}`} />
                    </td>}
                    <td className="px-3 py-3 font-bold text-black">
                      {canArchiveRow(row)
                        ? <button type="button" onClick={() => openArchiveForm(row)} className="text-left hover:underline"
                            title="Open the Archive Document form for this record">
                            {row.reference || '—'}
                          </button>
                        : row.reference || '—'}
                    </td>
                    <td className="max-w-[280px] px-3 py-3">
                      <span className="font-semibold text-black">{row.title || '—'}</span>
                      {row.summary && <span className="mt-1 block truncate text-[10px] text-black" title={row.summary}>{row.summary}</span>}
                    </td>
                    <td className="px-3 py-3">{row.documentType || '—'}</td>
                    <td className="px-3 py-3">{row.department || '—'}</td>
                    <td className="px-3 py-3">{row.createdBy || '—'}</td>
                    <td className="whitespace-nowrap px-3 py-3">{dateTimeLabel(row.createdAt)}</td>
                    <td className="px-3 py-3">{row.status || '—'}</td>
                    <td className="px-3 py-3">
                      <div className="flex flex-wrap gap-1.5">
                        <button type="button" onClick={() => openDetail(row, 'document')} title="View Document"
                          className="inline-flex items-center gap-1 border border-brand bg-white px-2 py-1 text-[10px] font-bold text-black hover:bg-hover">
                          <Eye size={12} />View
                        </button>
                        <button type="button" onClick={() => openDetail(row, 'details')} title="View Details"
                          className="inline-flex items-center gap-1 border border-brand bg-white px-2 py-1 text-[10px] font-bold text-black hover:bg-hover">
                          <FileSearch size={12} />Details
                        </button>
                        <button type="button" disabled={downloadBusy === `${row.sourceKey}-${row.recordId}`} onClick={() => download(row)}
                          title="Download PDF"
                          className="inline-flex items-center gap-1 border border-brand bg-white px-2 py-1 text-[10px] font-bold text-black hover:bg-hover disabled:opacity-50">
                          <Download size={12} />{downloadBusy === `${row.sourceKey}-${row.recordId}` ? 'Preparing…' : 'PDF'}
                        </button>
                        <button type="button" onClick={() => openDetail(row, 'document', true)} title="Print"
                          className="inline-flex items-center gap-1 border border-brand bg-white px-2 py-1 text-[10px] font-bold text-black hover:bg-hover">
                          <Printer size={12} />Print
                        </button>
                        {canArchiveRow(row) && <button type="button" onClick={() => openArchiveForm(row)} title="Archive this document"
                          className="inline-flex items-center gap-1 border border-brand bg-white px-2 py-1 text-[10px] font-bold text-black hover:bg-hover">
                          <FolderArchive size={12} />Archive
                        </button>}
                      </div>
                    </td>
                  </tr>)}
                </tbody>
              </table>
            </TableScroll> : <EmptyState title="No documents available"
              description={`No documents were created on ${dayLabel(selectedDayEntry)}${filters.search || filters.category || filters.department || filters.createdBy || filters.status ? ' matching these filters' : ''}.`} />}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-subtle px-4 py-3">
              <span className="text-[10px] text-black">
                Page {listing?.page || 1} of {totalPages}
              </span>
              <div className="flex gap-2">
                <button type="button" disabled={(listing?.page || 1) <= 1} onClick={() => setFilters((current) => ({ ...current, page: Math.max(1, (current.page || 1) - 1) }))}
                  className={secondaryButtonClass('disabled:opacity-40')}>Previous</button>
                <button type="button" disabled={(listing?.page || 1) >= totalPages} onClick={() => setFilters((current) => ({ ...current, page: (current.page || 1) + 1 }))}
                  className={secondaryButtonClass('disabled:opacity-40')}>Next</button>
              </div>
            </div>
          </section>}
    </>;
  }

  return <div className="space-y-5">
    {content}
    {feedbackNode}
    {yearDialogNode}
    {archiveNode}
    {detailNode}
    {shareNode}
    {sharesNode}
  </div>;
}
