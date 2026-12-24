import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, CalendarDays, ChevronRight, ClipboardCheck, Download, FileSearch,
  FolderArchive, Inbox, Plus, Search, Send, Share2, Trash2, X
} from 'lucide-react';
import Modal from '../ui/Modal.jsx';
import PrintButton from '../ui/PrintButton.jsx';
import { exportActionClass } from '../ui/exportActionStyle.js';
import ProcurementReviewDocument from './ProcurementReviewDocument.jsx';
import { api } from '../../services/api.js';
import { downloadBinary, previewBinary } from '../../utils/attachments.js';
import { dateTimeLabel } from '../../utils/format.js';
import { rolesForUser } from '../../utils/access.js';
import { groupDaysIntoWeeks, weekEndForDate, weekStartForDate } from '../../utils/documentArchiveCalendar.js';
import RecordDocument from '../documents/RecordDocument.jsx';
import ArchiveDocumentForm, { archiveFormTypeForSource } from './ArchiveDocumentForm.jsx';
import DocumentShareModal from './DocumentShareModal.jsx';
import DocumentSharesModal from './DocumentSharesModal.jsx';
import { EmptyState, ErrorState, LoadingState, TableScroll, secondaryButtonClass } from './PortalUi.jsx';

const MONTH_FALLBACK = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

function ArchiveDownloadButton({ format, busy = false, onClick }) {
  const label = format === 'xlsx' ? 'Download Excel' : 'Download PDF';
  return <button type="button" disabled={busy} onClick={onClick} title={label}
    className={`no-print ${exportActionClass}`}>
    <Download size={16} aria-hidden="true" />
    {busy ? 'Preparing…' : label}
  </button>;
}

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

function dateLabel(value, options = { day: 'numeric', month: 'long', year: 'numeric' }) {
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return String(value || '');
  return new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }).format(date);
}

function weekRangeLabel(entry) {
  return `${dateLabel(entry.startDate, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} – ${dateLabel(entry.endDate, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}`;
}

function dayName(value) {
  return dateLabel(value, { weekday: 'long' });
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

function DepartmentCard({ entry, onOpen }) {
  return <button type="button" onClick={() => onOpen(entry)}
    className="flex min-h-36 flex-col justify-between rounded-xl border border-brand bg-white p-5 text-left transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">
    <span className="flex items-start justify-between gap-3">
      <span className="display-font text-lg font-extrabold tracking-tight text-black">{entry.name}</span>
      <FolderArchive size={22} className="shrink-0 text-black" aria-hidden="true" />
    </span>
    <span className="mt-5">
      <span className="block text-xs font-bold text-black">
        {entry.total} accessible document{entry.total === 1 ? '' : 's'}
      </span>
      <span className="mt-3 inline-flex items-center gap-1 text-[11px] font-bold text-black">
        Open department archive <ChevronRight size={13} />
      </span>
    </span>
  </button>;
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

function WeekCard({ entry, onOpen }) {
  return <button type="button" onClick={() => onOpen(entry)}
    className="flex min-h-32 flex-col justify-between rounded-xl border border-brand bg-white p-4 text-left transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">
    <span className="flex items-start justify-between gap-2">
      <span>
        <span className="block text-sm font-extrabold text-black">Week {entry.week}</span>
        <span className="mt-1 block text-[11px] leading-5 text-black">{weekRangeLabel(entry)}</span>
        <span className="mt-1 block text-[11px] font-bold text-black">
          {entry.total} document{entry.total === 1 ? '' : 's'}
        </span>
      </span>
      <CalendarDays size={18} className="shrink-0 text-black" aria-hidden="true" />
    </span>
    <span className="mt-4 inline-flex items-center gap-1 text-[10px] font-bold text-black">
      Open week <ChevronRight size={12} />
    </span>
  </button>;
}

function DayCard({ entry, onOpen }) {
  return <button type="button" onClick={() => onOpen(entry)}
    className="flex min-h-28 flex-col justify-between rounded-xl border border-brand bg-white p-4 text-left transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">
    <span className="flex items-start justify-between gap-2">
      <span>
        <span className="block text-sm font-extrabold text-black">{dayName(entry.date)}</span>
        <span className="mt-1 block text-[11px] text-black">{dateLabel(entry.date)}</span>
        <span className="mt-1 block text-[11px] font-bold text-black">
          {entry.total} document{entry.total === 1 ? '' : 's'}
        </span>
      </span>
      <CalendarDays size={18} className="shrink-0 text-black" aria-hidden="true" />
    </span>
    <span className="mt-4 inline-flex items-center gap-1 text-[10px] font-bold text-black">
      Open day <ChevronRight size={12} />
    </span>
  </button>;
}

function DestinationCard({ entry, selected, loading, onOpen }) {
  const label = `${entry.destination} Documents`;
  return <button type="button" disabled={loading} onClick={() => onOpen(entry.destination)}
    aria-pressed={selected}
    className={`flex min-h-36 flex-col justify-between rounded-xl border p-5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-60 ${
      selected ? 'border-brand bg-accent-tint' : 'border-brand bg-white hover:bg-hover'
    }`}>
    <span className="flex items-start justify-between gap-3">
      <span className="display-font text-lg font-extrabold tracking-tight text-black">{entry.destination}</span>
      <FolderArchive size={22} className="shrink-0 text-black" aria-hidden="true" />
    </span>
    <span className="mt-5">
      <span className="block text-xs font-bold text-black">
        {entry.total} accessible document{entry.total === 1 ? '' : 's'}
      </span>
      <span className="mt-3 inline-flex items-center gap-1 text-[11px] font-bold text-black">
        Open {label} <ChevronRight size={13} />
      </span>
    </span>
  </button>;
}

function ArchiveBreadcrumbs({ entries }) {
  return <nav aria-label="Archive breadcrumb"
    className="flex flex-wrap items-center gap-1.5 rounded-xl border border-brand bg-white px-3 py-2 shadow-sm">
    {entries.map((entry, index) => <span key={`${entry.label}-${index}`} className="inline-flex items-center gap-1.5">
      {index > 0 && <ChevronRight size={13} className="shrink-0 text-black" aria-hidden="true" />}
      {entry.onClick
        ? <button type="button" onClick={entry.onClick}
            className="rounded-md border border-transparent px-2.5 py-1.5 text-[11px] font-semibold text-black transition-colors hover:border-brand hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">
            {entry.label}
          </button>
        : <span aria-current="page"
            className="rounded-md border border-brand bg-accent-tint px-2.5 py-1.5 text-[11px] font-extrabold text-black">
            {entry.label}
          </span>}
    </span>)}
  </nav>;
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
  const [departments, setDepartments] = useState([]);
  const [departmentsLoading, setDepartmentsLoading] = useState(true);
  const [departmentsError, setDepartmentsError] = useState('');
  const [selectedDepartment, setSelectedDepartment] = useState(null);
  const [years, setYears] = useState([]);
  const [yearsLoading, setYearsLoading] = useState(true);
  const [yearsError, setYearsError] = useState('');
  const [selectedYear, setSelectedYear] = useState(null);
  const [months, setMonths] = useState([]);
  const [monthsLoading, setMonthsLoading] = useState(false);
  const [monthsError, setMonthsError] = useState('');
  const [monthsRetry, setMonthsRetry] = useState(0);
  const [selectedMonth, setSelectedMonth] = useState(null);
  const [weeks, setWeeks] = useState([]);
  const [weeksLoading, setWeeksLoading] = useState(false);
  const [weeksError, setWeeksError] = useState('');
  const [weeksRetry, setWeeksRetry] = useState(0);
  const [selectedWeek, setSelectedWeek] = useState(null);
  const [days, setDays] = useState([]);
  const [selectedDay, setSelectedDay] = useState(null);
  const [destinations, setDestinations] = useState([]);
  const [destinationsLoading, setDestinationsLoading] = useState(false);
  const [destinationsError, setDestinationsError] = useState('');
  const [destinationsRetry, setDestinationsRetry] = useState(0);
  const [selectedDestination, setSelectedDestination] = useState(null);
  const [listing, setListing] = useState(null);
  const [listingLoading, setListingLoading] = useState(false);
  const [listingError, setListingError] = useState('');
  const [listingRetry, setListingRetry] = useState(0);
  const [filters, setFilters] = useState({
    search: '', category: '', department: '', createdBy: '', status: '', page: 1
  });
  const [detail, setDetail] = useState(null);
  const [detailDepartmentScoped, setDetailDepartmentScoped] = useState(true);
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

  const loadDepartments = useCallback(async () => {
    setDepartmentsLoading(true);
    setDepartmentsError('');
    try {
      const response = await api('/documents/archive/departments');
      setDepartments(response.departments || []);
    } catch (exception) {
      setDepartmentsError(exception.message || 'The archive departments could not be loaded.');
    } finally {
      setDepartmentsLoading(false);
    }
  }, []);

  const loadYears = useCallback(async () => {
    setYearsLoading(true);
    setYearsError('');
    try {
      const path = selectedDepartment
        ? `/documents/archive/years?departmentId=${encodeURIComponent(selectedDepartment)}`
        : '/documents/archive/years';
      const response = await api(path);
      setYears(response.years || []);
    } catch (exception) {
      setYearsError(exception.message || 'The document archive could not be loaded.');
    } finally {
      setYearsLoading(false);
    }
  }, [selectedDepartment]);

  useEffect(() => { void loadDepartments(); }, [loadDepartments]);
  useEffect(() => { void loadYears(); }, [loadYears]);

  useEffect(() => {
    if (!feedback) return undefined;
    const timer = window.setTimeout(() => setFeedback(null), feedback.type === 'error' ? 8000 : 5000);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  useEffect(() => {
    const departmentId = String(query.departmentId || '');
    if (!departmentId || !departments.length) return;
    if (departments.some((entry) => String(entry.id) === departmentId)) {
      setSelectedDepartment(departmentId);
    }
  }, [departments, query.departmentId]);

  useEffect(() => {
    if (!selectedDepartment) return;
    const year = Number(query.year);
    const month = Number(query.month);
    const day = Number(query.day);
    if (!Number.isInteger(year) || year < 1900) return;
    setSelectedYear(year);
    if (Number.isInteger(month) && month >= 1 && month <= 12) setSelectedMonth(month);
    if (Number.isInteger(day) && day >= 1 && day <= 31 && Number.isInteger(month) && month >= 1 && month <= 12) {
      const date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const parsed = new Date(`${date}T00:00:00Z`);
      if (parsed.toISOString().slice(0, 10) === date) {
        setSelectedDay(day);
        setSelectedWeek(weekStartForDate(date));
        if (['Finance', 'Procurement'].includes(query.destination)) setSelectedDestination(query.destination);
      }
    }
  }, [selectedDepartment, query.year, query.month, query.day, query.destination]);

  useEffect(() => {
    if (!query.shared) return;
    setSharesBox('received');
    setInitialShareId(query.shared);
  }, [query.shared]);

  useEffect(() => {
    if (!selectedDepartment || !selectedYear) { setMonths([]); return undefined; }
    let active = true;
    setMonthsLoading(true);
    setMonthsError('');
    api(`/documents/archive/years/${selectedYear}/months?departmentId=${encodeURIComponent(selectedDepartment)}`)
      .then((response) => { if (active) setMonths(response.months || []); })
      .catch((exception) => { if (active) setMonthsError(exception.message || 'The monthly archive could not be loaded.'); })
      .finally(() => { if (active) setMonthsLoading(false); });
    return () => { active = false; };
  }, [selectedDepartment, selectedYear, monthsRetry]);

  useEffect(() => {
    if (!selectedDepartment || !selectedYear || !selectedMonth) { setWeeks([]); setDays([]); return undefined; }
    let active = true;
    setWeeksLoading(true);
    setWeeksError('');
    api(`/documents/archive/years/${selectedYear}/months/${selectedMonth}/days?departmentId=${encodeURIComponent(selectedDepartment)}`)
      .then((response) => {
        if (!active) return;
        const monthDays = response.days || [];
        setDays(monthDays);
        setWeeks(groupDaysIntoWeeks(monthDays, selectedYear, selectedMonth));
      })
      .catch((exception) => { if (active) setWeeksError(exception.message || 'The weekly archive could not be loaded.'); })
      .finally(() => { if (active) setWeeksLoading(false); });
    return () => { active = false; };
  }, [selectedDepartment, selectedYear, selectedMonth, weeksRetry]);

  useEffect(() => {
    if (!selectedDepartment || !selectedYear || !selectedMonth || !selectedDay) {
      setDestinations([]);
      setSelectedDestination(null);
      return undefined;
    }
    let active = true;
    setDestinationsLoading(true);
    setDestinationsError('');
    const path = `/documents/archive/years/${selectedYear}/months/${selectedMonth}/days/${selectedDay}/destinations?departmentId=${encodeURIComponent(selectedDepartment)}`;
    api(path)
      .then((response) => { if (active) setDestinations(response.destinations || []); })
      .catch((exception) => { if (active) setDestinationsError(exception.message || 'The document destinations could not be loaded.'); })
      .finally(() => { if (active) setDestinationsLoading(false); });
    return () => { active = false; };
  }, [selectedDepartment, selectedYear, selectedMonth, selectedDay, destinationsRetry]);

  useEffect(() => {
    if (!selectedDepartment || !selectedYear || !selectedMonth || !selectedDay || !selectedDestination) {
      setListing(null);
      return undefined;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      setListingLoading(true);
      setListingError('');
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(filters)) {
        if (value !== '' && value !== null && value !== undefined) params.set(key, String(value));
      }
      const path = `/documents/archive/years/${selectedYear}/months/${selectedMonth}/days/${selectedDay}/documents`;
      params.set('departmentId', selectedDepartment);
      params.set('destination', selectedDestination);
      api(`${path}?${params}`)
        .then((response) => { if (active) setListing(response); })
        .catch((exception) => { if (active) setListingError(exception.message || 'The documents for this day could not be loaded.'); })
        .finally(() => { if (active) setListingLoading(false); });
    }, 250);
    return () => { active = false; window.clearTimeout(timer); };
  }, [selectedDepartment, selectedYear, selectedMonth, selectedDay, selectedDestination, filters, listingRetry]);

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
  const selectedDepartmentEntry = departments.find((entry) => String(entry.id) === String(selectedDepartment)) || null;
  const selectedYearEntry = years.find((entry) => Number(entry.year) === Number(selectedYear)) || null;
  const selectedWeekEntry = weeks.find((entry) => entry.startDate === selectedWeek) || null;
  const weekDays = selectedWeek
    ? days.filter((entry) => entry.date >= selectedWeek && entry.date <= weekEndForDate(selectedWeek))
    : [];
  const selectedDayEntry = selectedDay
    ? days.find((entry) => entry.date === `${selectedYear}-${String(selectedMonth).padStart(2, '0')}-${String(selectedDay).padStart(2, '0')}`) || {
      day: selectedDay, month: selectedMonth, year: selectedYear,
      date: `${selectedYear}-${String(selectedMonth).padStart(2, '0')}-${String(selectedDay).padStart(2, '0')}`
    }
    : null;

  function openDepartment(department) {
    setSelectedDepartment(String(department.id));
    setSelectedYear(null);
    setSelectedMonth(null);
    setSelectedWeek(null);
    setSelectedDay(null);
    setSelectedDestination(null);
    setListing(null);
    setListingError('');
    setFilters({ search: '', category: '', department: '', createdBy: '', status: '', page: 1 });
    setNotice('');
  }

  function closeDepartment() {
    setSelectedDepartment(null);
    setSelectedYear(null);
    setSelectedMonth(null);
    setSelectedWeek(null);
    setSelectedDay(null);
    setSelectedDestination(null);
    setListing(null);
    setListingError('');
  }

  function departmentScopedPath(path, scoped = true) {
    if (!scoped || !selectedDepartment) return path;
    return `${path}${path.includes('?') ? '&' : '?'}departmentId=${encodeURIComponent(selectedDepartment)}`;
  }

  function showFeedback(type, message) {
    setFeedback({ type, message });
  }

  function openYear(year) {
    setSelectedYear(year);
    setSelectedMonth(null);
    setSelectedWeek(null);
    setSelectedDay(null);
    setSelectedDestination(null);
    setListing(null);
    setListingError('');
    setFilters({ search: '', category: '', department: '', createdBy: '', status: '', page: 1 });
    setNotice('');
  }

  function openMonth(month) {
    setSelectedMonth(month);
    setSelectedWeek(null);
    setSelectedDay(null);
    setSelectedDestination(null);
    setListing(null);
    setListingError('');
    setFilters({ search: '', category: '', department: '', createdBy: '', status: '', page: 1 });
    setNotice('');
  }

  function openWeek(week) {
    setSelectedWeek(week.startDate);
    setSelectedDay(null);
    setSelectedDestination(null);
    setListing(null);
    setListingError('');
    setFilters({ search: '', category: '', department: '', createdBy: '', status: '', page: 1 });
    setNotice('');
  }

  function openDay(day) {
    setSelectedYear(Number(day.year));
    setSelectedMonth(Number(day.month));
    setSelectedWeek(weekStartForDate(day.date));
    setSelectedDay(Number(day.day));
    setSelectedDestination(null);
    setDestinations([]);
    setListing(null);
    setListingError('');
    setFilters({ search: '', category: '', department: '', createdBy: '', status: '', page: 1 });
    setNotice('');
  }

  function openDestination(destination) {
    setSelectedDestination(destination);
    setListing(null);
    setListingError('');
    setFilters({ search: '', category: '', department: '', createdBy: '', status: '', page: 1 });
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
      const response = await api(departmentScopedPath(`/documents/archive/years/${entry.year}/months/${entry.month}/selection`));
      selectDocuments(response.documents || []);
      setNotice(`${response.total || 0} document${response.total === 1 ? '' : 's'} selected from ${entry.name} ${entry.year}.`);
    } catch (exception) {
      showFeedback('error', exception.message || 'The documents in this month could not be selected.');
    } finally {
      setBulkBusy('');
    }
  }

  async function selectAllInDay(entry) {
    if (!selectedDestination) return;
    setBulkBusy(`day-${entry.year}-${entry.month}-${entry.day}`);
    setNotice('');
    try {
      const path = `/documents/archive/years/${entry.year}/months/${entry.month}/days/${entry.day}/selection?destination=${encodeURIComponent(selectedDestination)}`;
      const response = await api(departmentScopedPath(path));
      selectDocuments(response.documents || []);
      setNotice(`${response.total || 0} ${selectedDestination} document${response.total === 1 ? '' : 's'} selected from ${dayLabel(entry)}.`);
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
      const response = await api(departmentScopedPath(`/documents/archive/years/${year}/selection`));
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
          setSelectedWeek(null);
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

  async function openDetail(row, tab = 'document', print = false, scoped = true) {
    setDetail(null);
    setDetailError('');
    setDetailLoading(true);
    setDetailTab(tab);
    setDetailDepartmentScoped(scoped);
    setAutoPrint(print);
    try {
      const response = await api(departmentScopedPath(`/documents/archive/documents/${row.sourceKey}/${row.recordId}`, scoped));
      setDetail(response);
    } catch (exception) {
      setDetailError(exception.message || 'The document could not be opened.');
      setAutoPrint(false);
    } finally {
      setDetailLoading(false);
    }
  }

  async function openReview(row, scoped = true) {
    setDetail(null);
    setDetailError('');
    setDetailLoading(true);
    setDetailTab('document');
    setDetailDepartmentScoped(true);
    setAutoPrint(false);
    try {
      const response = await api(departmentScopedPath(`/documents/archive/documents/${row.sourceKey}/${row.recordId}/review`, scoped));
      setDetail(response);
    } catch (exception) {
      setDetailError(exception.message || 'The procurement file could not be opened.');
    } finally {
      setDetailLoading(false);
    }
  }

  async function download(row, format = 'pdf', scoped = true) {
    setDownloadBusy(`${row.sourceKey}-${row.recordId}`);
    setNotice('');
    try {
      const fileName = `${row.reference || 'document'}.${format}`;
      await downloadBinary(
        departmentScopedPath(`/documents/archive/documents/${row.sourceKey}/${row.recordId}/${format}`, scoped),
        fileName
      );
      showFeedback('success', `Saved ${fileName}`);
    } catch (exception) {
      showFeedback('error', exception.message || 'The document could not be downloaded.');
    } finally {
      setDownloadBusy('');
    }
  }

  async function downloadReview(row, scoped = true) {
    setDownloadBusy(`${row.sourceKey}-${row.recordId}-review`);
    setNotice('');
    try {
      const fileName = `Procurement-review-${row.reference || 'document'}.pdf`;
      await downloadBinary(
        departmentScopedPath(`/documents/archive/documents/${row.sourceKey}/${row.recordId}/review/pdf`, scoped),
        fileName
      );
      showFeedback('success', `Saved ${fileName}`);
    } catch (exception) {
      showFeedback('error', exception.message || 'The procurement review could not be downloaded.');
    } finally {
      setDownloadBusy('');
    }
  }

  async function downloadReviewAttachment(attachment) {
    const fileName = attachment.fileName || 'review-attachment';
    setDownloadBusy(`review-attachment-${attachment.id}`);
    try {
      await downloadBinary(attachment.downloadUrl, fileName);
      showFeedback('success', `Saved ${fileName}`);
    } catch (exception) {
      showFeedback('error', exception.message || 'The review attachment could not be downloaded.');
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
    title={detail?.review
      ? `Procurement document review · ${detail.review.root?.requestReference || detail.document?.reference || ''}`
      : detail?.document?.reference ? `Archived document details · ${detail.document.reference}` : 'Archived document details'} size="xl"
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
              {!detail.review && <button type="button" onClick={() => openReview(detail.document, detailDepartmentScoped)}
                className={secondaryButtonClass()}>
                <ClipboardCheck size={14} />Review
              </button>}
              <button type="button" onClick={() => { setDetail(null); setDetailError(''); openArchiveForm(detail.document); }}
                className={secondaryButtonClass()}>
                <Plus size={14} />Archive Document
              </button>
              <PrintButton label="Print" />
              <ArchiveDownloadButton
                format="pdf"
                busy={downloadBusy === `${detail.document.sourceKey}-${detail.document.recordId}`
                  || downloadBusy === `${detail.document.sourceKey}-${detail.document.recordId}-review`}
                onClick={() => (detail.review
                  ? downloadReview(detail.document, detailDepartmentScoped)
                  : download(detail.document, 'pdf', detailDepartmentScoped))}
              />
              {!detail.review && <ArchiveDownloadButton
                format="xlsx"
                busy={downloadBusy === `${detail.document.sourceKey}-${detail.document.recordId}`}
                onClick={() => download(detail.document, 'xlsx')}
              />}
            </div>
          </div>
          {detailTab === 'document'
            ? detail.review
              ? <ProcurementReviewDocument review={detail.review}
                  onViewDocument={(source) => openDetail(source, 'document', false, detailDepartmentScoped)}
                  onDownloadDocument={(source) => download(source, 'pdf', detailDepartmentScoped)}
                  onPrintDocument={(source) => openDetail(source, 'document', true, detailDepartmentScoped)}
                  onDownloadAttachment={downloadReviewAttachment} />
              : <RecordDocument document={detail.official} />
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
                    const path = departmentScopedPath(
                      `/documents/archive/archived-documents/${detail.document.recordId}/attachments/${attachment.id}`,
                      detailDepartmentScoped
                    );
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
      void Promise.all([loadDepartments(), loadYears()]);
      setListingRetry((current) => current + 1);
    }}
    onError={(message) => showFeedback('error', message)} /> : null;

  const sharesNode = sharesBox ? <DocumentSharesModal box={sharesBox} initialShareId={initialShareId}
    onClose={() => { setSharesBox(null); setInitialShareId(null); }}
    onOpenDocument={(item) => { setSharesBox(null); void openDetail(item, 'document', false, false); }}
    onDownloadDocument={(item) => { void download(item, 'pdf', false); }} /> : null;

  let content = null;
  if (!selectedDepartment) {
    content = <>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[10px] font-extrabold uppercase tracking-[.14em] text-black">Document control</p>
          <h1 className="display-font mt-1 text-2xl font-extrabold tracking-tight text-black">Document Archive</h1>
          <p className="mt-2 max-w-3xl text-xs leading-5 text-black">
            Select a department to browse the archived documents you are authorized to access. Documents
            remain linked to their original procurement records and are grouped by date.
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
      {departmentsLoading ? <LoadingState label="Loading accessible departments…" />
        : departmentsError ? <ErrorState message={departmentsError} onRetry={loadDepartments} />
          : departments.length ? <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {departments.map((entry) => <DepartmentCard key={entry.id} entry={entry} onOpen={openDepartment} />)}
          </div> : <EmptyState title="No accessible departments"
            description="No archived documents are currently available in your archive scope." />}
    </>;
  } else if (!selectedYear) {
    content = <>
      <ArchiveBreadcrumbs entries={[{ label: selectedDepartmentEntry?.name || 'Department' }]} />
      <button type="button" onClick={closeDepartment}
        className="inline-flex items-center gap-1.5 text-xs font-bold text-black hover:underline">
        <ArrowLeft size={14} />All departments
      </button>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[10px] font-extrabold uppercase tracking-[.14em] text-black">Department archive</p>
          <h1 className="display-font mt-1 text-2xl font-extrabold tracking-tight text-black">
            {selectedDepartmentEntry?.name || 'Department'}
          </h1>
          <p className="mt-2 text-xs leading-5 text-black">Choose a year to browse its complete calendar archive.</p>
        </div>
        {sharedActions}
      </header>
      {notice && <p role="status" className="rounded-lg border border-brand bg-white px-4 py-3 text-xs text-black">{notice}</p>}
      {selectionNode}
      {yearsLoading ? <LoadingState label="Loading archive years…" />
        : yearsError ? <ErrorState message={yearsError} onRetry={loadYears} />
          : years.length ? <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {years.map((entry) => <YearCard key={entry.year} entry={entry} onOpen={openYear}
              onSelectAll={canShare ? selectAllInYear : undefined}
              onDelete={canManageYears && entry.registered && !entry.total ? openDeleteYear : undefined}
              selectBusy={bulkBusy === `year-${entry.year}`} />)}
          </div> : <EmptyState title="No archive years"
            description={`No accessible documents are available for ${selectedDepartmentEntry?.name || 'this department'}.`} />}
    </>;
  } else if (!selectedMonth) {
    content = <>
      <ArchiveBreadcrumbs entries={[
        { label: selectedDepartmentEntry?.name || 'Department', onClick: closeDepartment },
        { label: String(selectedYear) }
      ]} />
      <button type="button" onClick={() => { setSelectedYear(null); setSelectedMonth(null); setSelectedWeek(null); setSelectedDay(null); }}
        className="inline-flex items-center gap-1.5 text-xs font-bold text-black hover:underline">
        <ArrowLeft size={14} />All years in {selectedDepartmentEntry?.name || 'department'}
      </button>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[10px] font-extrabold uppercase tracking-[.14em] text-black">Year archive</p>
          <h1 className="display-font mt-1 text-2xl font-extrabold tracking-tight text-black">{selectedYear}</h1>
          <p className="mt-2 text-xs leading-5 text-black">
            {selectedYearEntry?.total ?? 0} documents in {selectedDepartmentEntry?.name || 'this department'} during {selectedYear}.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canShare && <button type="button" disabled={bulkBusy === `year-${selectedYear}`} onClick={() => selectAllInYear(selectedYear)}
            className={secondaryButtonClass('disabled:opacity-40')}>
            Select All in Year
          </button>}
          {sharedActions}
        </div>
      </header>
      {notice && <p role="status" className="rounded-lg border border-brand bg-white px-4 py-3 text-xs text-black">{notice}</p>}
      {selectionNode}
      {monthsLoading ? <LoadingState label="Loading monthly archive…" />
        : monthsError ? <ErrorState message={monthsError} onRetry={() => setMonthsRetry((current) => current + 1)} />
          : months.length ? <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
            {months.map((entry) => <MonthCard key={entry.month} entry={entry} onOpen={openMonth}
              onSelectAll={canShare ? selectAllInMonth : undefined}
              selectBusy={bulkBusy === `month-${entry.year}-${entry.month}`} />)}
          </div> : <EmptyState title="No months available"
            description={`The calendar months for ${selectedYear} could not be loaded.`} />}
    </>;
  } else if (!selectedWeek) {
    content = <>
      <ArchiveBreadcrumbs entries={[
        { label: selectedDepartmentEntry?.name || 'Department', onClick: closeDepartment },
        { label: String(selectedYear), onClick: () => { setSelectedMonth(null); setSelectedWeek(null); setSelectedDay(null); } },
        { label: periodLabel(selectedYear, monthName) }
      ]} />
      <button type="button" onClick={() => { setSelectedMonth(null); setSelectedWeek(null); setSelectedDay(null); }}
        className="inline-flex items-center gap-1.5 text-xs font-bold text-black hover:underline">
        <ArrowLeft size={14} />All months of {selectedYear}
      </button>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[10px] font-extrabold uppercase tracking-[.14em] text-black">Monthly archive</p>
          <h1 className="display-font mt-1 text-2xl font-extrabold tracking-tight text-black">{periodLabel(selectedYear, monthName)}</h1>
          <p className="mt-2 text-xs leading-5 text-black">Weeks are Monday through Sunday. Week counts include this month only; boundary weeks show all seven calendar days.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canShare && <button type="button" disabled={bulkBusy === `month-${selectedYear}-${selectedMonth}`}
            onClick={() => selectAllInMonth({ year: selectedYear, month: selectedMonth, name: monthName })}
            className={secondaryButtonClass('disabled:opacity-40')}>Select All in Month</button>}
          {sharedActions}
        </div>
      </header>
      {notice && <p role="status" className="rounded-lg border border-brand bg-white px-4 py-3 text-xs text-black">{notice}</p>}
      {selectionNode}
      {weeksLoading ? <LoadingState label={`Loading weeks for ${monthName} ${selectedYear}…`} />
        : weeksError ? <ErrorState message={weeksError} onRetry={() => setWeeksRetry((current) => current + 1)} />
          : weeks.length ? <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
            {weeks.map((entry) => <WeekCard key={entry.startDate} entry={entry} onOpen={openWeek} />)}
          </div> : <EmptyState title="No weeks available"
            description={`No accessible documents were found in ${monthName} ${selectedYear}.`} />}
    </>;
  } else if (!selectedDay) {
    const weekLabel = selectedWeekEntry ? `Week ${selectedWeekEntry.week}` : `Week of ${dateLabel(selectedWeek)}`;
    content = <>
      <ArchiveBreadcrumbs entries={[
        { label: selectedDepartmentEntry?.name || 'Department', onClick: closeDepartment },
        { label: String(selectedYear), onClick: () => { setSelectedMonth(null); setSelectedWeek(null); setSelectedDay(null); } },
        { label: periodLabel(selectedYear, monthName), onClick: () => { setSelectedWeek(null); setSelectedDay(null); } },
        { label: weekLabel }
      ]} />
      <button type="button" onClick={() => { setSelectedWeek(null); setSelectedDay(null); }}
        className="inline-flex items-center gap-1.5 text-xs font-bold text-black hover:underline">
        <ArrowLeft size={14} />Weeks in {monthName} {selectedYear}
      </button>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[10px] font-extrabold uppercase tracking-[.14em] text-black">Weekly archive</p>
          <h1 className="display-font mt-1 text-2xl font-extrabold tracking-tight text-black">{weekLabel}</h1>
          <p className="mt-2 text-xs leading-5 text-black">{selectedWeekEntry ? weekRangeLabel(selectedWeekEntry) : ''}</p>
          <p className="mt-1 text-xs leading-5 text-black">Days below include only documents dated in {monthName} {selectedYear}.</p>
        </div>
        {sharedActions}
      </header>
      {weekDays.length === 7 ? <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
        {weekDays.map((entry) => <DayCard key={entry.date} entry={entry} onOpen={openDay} />)}
      </div> : <EmptyState title="No days available"
        description={`The complete calendar week for ${weekLabel} could not be loaded.`} />}
    </>;
  } else {
    const archivePeriod = dayLabel(selectedDayEntry);
    const weekLabel = selectedWeekEntry ? `Week ${selectedWeekEntry.week}` : `Week of ${dateLabel(selectedWeek)}`;
    const selectedDestinationEntry = destinations.find((entry) => entry.destination === selectedDestination);
    content = <>
      <ArchiveBreadcrumbs entries={[
        { label: selectedDepartmentEntry?.name || 'Department', onClick: closeDepartment },
        { label: String(selectedYear), onClick: () => { setSelectedMonth(null); setSelectedWeek(null); setSelectedDay(null); } },
        { label: periodLabel(selectedYear, monthName), onClick: () => { setSelectedWeek(null); setSelectedDay(null); } },
        { label: weekLabel, onClick: () => setSelectedDay(null) },
        { label: archivePeriod, onClick: selectedDestination ? () => setSelectedDestination(null) : undefined },
        ...(selectedDestination ? [{ label: selectedDestination }] : [])
      ]} />
      <button type="button" onClick={() => selectedDestination ? setSelectedDestination(null) : setSelectedDay(null)}
        className="inline-flex items-center gap-1.5 text-xs font-bold text-black hover:underline">
        <ArrowLeft size={14} />{selectedDestination ? 'Finance and Procurement destinations' : `Days in ${weekLabel}`}
      </button>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[10px] font-extrabold uppercase tracking-[.14em] text-black">
            {selectedDestination ? `${selectedDestination} destination` : 'Day archive'}
          </p>
          <h1 className="display-font mt-1 text-2xl font-extrabold tracking-tight text-black">
            {selectedDestination ? `${selectedDestination} documents · ${archivePeriod}` : `Documents in ${archivePeriod}`}
          </h1>
          <p className="mt-2 text-xs leading-5 text-black">
            {selectedDestination
              ? `${listing?.total ?? 0} ${selectedDestination} document${listing?.total === 1 ? '' : 's'} found for ${archivePeriod}.`
              : 'Choose Finance or Procurement to view documents routed to that destination.'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canShare && selectedDestination && <button type="button" disabled={bulkBusy === `day-${selectedYear}-${selectedMonth}-${selectedDay}`}
            onClick={() => selectAllInDay(selectedDayEntry)}
            className={secondaryButtonClass('disabled:opacity-40')}>
            Select All in {selectedDestination}
          </button>}
          {sharedActions}
        </div>
      </header>

      {notice && <p role="status" className="rounded-lg border border-brand bg-white px-4 py-3 text-xs text-black">{notice}</p>}
      {selectionNode}

      {destinationsLoading ? <LoadingState label={`Loading destinations for ${archivePeriod}…`} />
        : destinationsError ? <ErrorState message={destinationsError} onRetry={() => setDestinationsRetry((current) => current + 1)} />
          : <div className="grid gap-4 sm:grid-cols-2">
            {destinations.map((entry) => <DestinationCard key={entry.destination} entry={entry}
              selected={entry.destination === selectedDestination} loading={false} onOpen={openDestination} />)}
          </div>}

      {selectedDestination && <>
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

      {listingLoading && !documentRows.length ? <LoadingState label={`Loading documents for ${archivePeriod}…`} />
        : listingError ? <ErrorState message={listingError} onRetry={() => setFilters((current) => ({ ...current }))} />
          : <section className="overflow-hidden border border-brand bg-white">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-subtle px-4 py-3">
              <h2 className="text-xs font-extrabold uppercase tracking-wide text-black">Documents in {archivePeriod}</h2>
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
                    <td className="whitespace-nowrap px-3 py-3">
                      <div className="flex flex-nowrap gap-1.5">
                        <button type="button" onClick={() => openReview(row)} title="Review complete procurement file"
                          className="inline-flex items-center gap-1 border border-brand bg-brand px-2 py-1 text-[10px] font-bold text-black hover:bg-accent-tint">
                          <ClipboardCheck size={12} />Review
                        </button>
                      </div>
                    </td>
                  </tr>)}
                </tbody>
              </table>
            </TableScroll> : <EmptyState title={selectedDay ? 'No documents found for this day' : 'No documents available'}
              description={selectedDestinationEntry?.total === 0
                ? 'No documents found for this destination on the selected date.'
                : `No documents were found for ${archivePeriod}${filters.search || filters.category || filters.department || filters.createdBy || filters.status ? ' matching these filters' : ''}.`} />}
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
      </>}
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
