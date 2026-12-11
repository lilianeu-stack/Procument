import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft, CalendarDays, ChevronRight, Download, Eye, FileSearch,
  FolderArchive, Printer, Search
} from 'lucide-react';
import Modal from '../ui/Modal.jsx';
import PrintButton from '../ui/PrintButton.jsx';
import { api } from '../../services/api.js';
import { downloadBinary } from '../../utils/attachments.js';
import { dateTimeLabel } from '../../utils/format.js';
import RecordDocument from '../documents/RecordDocument.jsx';
import { EmptyState, ErrorState, LoadingState, TableScroll, secondaryButtonClass } from './PortalUi.jsx';

const MONTH_FALLBACK = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

function periodLabel(year, monthName) {
  return monthName ? `${monthName} ${year}` : String(year || '');
}

function YearCard({ entry, onOpen }) {
  return <button type="button" onClick={() => onOpen(entry.year)}
    className="group flex min-h-40 flex-col justify-between rounded-xl border border-brand bg-white p-5 text-left transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">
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
  </button>;
}

function MonthCard({ entry, onOpen }) {
  return <button type="button" onClick={() => onOpen(entry.month)}
    className="group flex min-h-32 flex-col justify-between rounded-xl border border-brand bg-white p-4 text-left transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">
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
  </button>;
}

export default function DocumentArchivePage({ portal = 'admin', query = {} }) {
  const [years, setYears] = useState([]);
  const [yearsLoading, setYearsLoading] = useState(true);
  const [yearsError, setYearsError] = useState('');
  const [selectedYear, setSelectedYear] = useState(null);
  const [months, setMonths] = useState([]);
  const [monthsLoading, setMonthsLoading] = useState(false);
  const [monthsError, setMonthsError] = useState('');
  const [selectedMonth, setSelectedMonth] = useState(null);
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
    const year = Number(query.year);
    const month = Number(query.month);
    if (!Number.isInteger(year) || year < 1900) return;
    setSelectedYear(year);
    if (Number.isInteger(month) && month >= 1 && month <= 12) setSelectedMonth(month);
  }, [query.year, query.month]);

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
    if (!selectedYear || !selectedMonth) { setListing(null); return undefined; }
    let active = true;
    const timer = window.setTimeout(() => {
      setListingLoading(true);
      setListingError('');
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(filters)) {
        if (value !== '' && value !== null && value !== undefined) params.set(key, String(value));
      }
      api(`/documents/archive/years/${selectedYear}/months/${selectedMonth}/documents?${params}`)
        .then((response) => { if (active) setListing(response); })
        .catch((exception) => { if (active) setListingError(exception.message || 'The monthly documents could not be loaded.'); })
        .finally(() => { if (active) setListingLoading(false); });
    }, 250);
    return () => { active = false; window.clearTimeout(timer); };
  }, [selectedYear, selectedMonth, filters]);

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

  function openYear(year) {
    setSelectedYear(year);
    setSelectedMonth(null);
    setFilters({ search: '', category: '', department: '', createdBy: '', status: '', page: 1 });
    setNotice('');
  }

  function openMonth(month) {
    setSelectedMonth(month);
    setFilters({ search: '', category: '', department: '', createdBy: '', status: '', page: 1 });
    setNotice('');
  }

  function setFilter(key, value) {
    setFilters((current) => ({ ...current, [key]: value, page: 1 }));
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
      setNotice(exception.message || 'The document could not be downloaded.');
    } finally {
      setDownloadBusy('');
    }
  }

  const documentRows = listing?.documents || [];
  const documentFilters = listing?.filters || { categories: [], departments: [], creators: [], statuses: [] };
  const totalPages = Math.max(1, Math.ceil((listing?.total || 0) / (listing?.pageSize || 25)));

  if (!selectedYear) {
    return <div className="space-y-5">
      <header>
        <p className="text-[10px] font-extrabold uppercase tracking-[.14em] text-black">Document control</p>
        <h1 className="display-font mt-1 text-2xl font-extrabold tracking-tight text-black">Document Archive</h1>
        <p className="mt-2 max-w-3xl text-xs leading-5 text-black">
          Every stored business document is filed automatically under the year and month of its creation date.
          Select a year to open its twelve monthly archives.
        </p>
      </header>
      {yearsLoading ? <LoadingState label="Loading archive years…" />
        : yearsError ? <ErrorState message={yearsError} onRetry={loadYears} />
          : years.length ? <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {years.map((entry) => <YearCard key={entry.year} entry={entry} onOpen={openYear} />)}
          </div> : <EmptyState title="No archive years" description="Documents appear automatically after they are created." />}
    </div>;
  }

  if (!selectedMonth) {
    return <div className="space-y-5">
      <button type="button" onClick={() => setSelectedYear(null)}
        className="inline-flex items-center gap-1.5 text-xs font-bold text-black hover:underline">
        <ArrowLeft size={14} />All archive years
      </button>
      <header>
        <p className="text-[10px] font-extrabold uppercase tracking-[.14em] text-black">Year archive</p>
        <h1 className="display-font mt-1 text-2xl font-extrabold tracking-tight text-black">{selectedYear}</h1>
        <p className="mt-2 text-xs leading-5 text-black">All twelve months of {selectedYear}. Months without documents remain visible with a zero count.</p>
      </header>
      {monthsLoading ? <LoadingState label="Loading monthly archive…" />
        : monthsError ? <ErrorState message={monthsError} onRetry={() => setSelectedYear(selectedYear)} />
          : <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
            {months.map((entry) => <MonthCard key={entry.month} entry={entry} onOpen={openMonth} />)}
          </div>}
    </div>;
  }

  return <div className="space-y-5">
    <button type="button" onClick={() => setSelectedMonth(null)}
      className="inline-flex items-center gap-1.5 text-xs font-bold text-black hover:underline">
      <ArrowLeft size={14} />All months of {selectedYear}
    </button>
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <p className="text-[10px] font-extrabold uppercase tracking-[.14em] text-black">Monthly archive</p>
        <h1 className="display-font mt-1 text-2xl font-extrabold tracking-tight text-black">{periodLabel(selectedYear, monthName)}</h1>
        <p className="mt-2 text-xs leading-5 text-black">
          {listing?.total ?? 0} document{listing?.total === 1 ? '' : 's'} created in {periodLabel(selectedYear, monthName)}.
        </p>
      </div>
    </header>

    {notice && <p role="status" className="rounded-lg border border-brand bg-white px-4 py-3 text-xs text-black">{notice}</p>}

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

    {listingLoading && !documentRows.length ? <LoadingState label="Loading monthly documents…" />
      : listingError ? <ErrorState message={listingError} onRetry={() => setFilters((current) => ({ ...current }))} />
        : <section className="overflow-hidden border border-brand bg-white">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-subtle px-4 py-3">
            <h2 className="text-xs font-extrabold uppercase tracking-wide text-black">Documents created in {periodLabel(selectedYear, monthName)}</h2>
            <span className="text-[10px] font-bold text-black">{listing?.total ?? 0} result{listing?.total === 1 ? '' : 's'}</span>
          </div>
          {documentRows.length ? <TableScroll minWidth={1120}>
            <table className="w-full text-left text-xs">
              <thead className="bg-white text-[10px] uppercase text-black">
                <tr>{['Document Reference', 'Document Title', 'Document Type', 'Department', 'Created By', 'Creation Date', 'Status', 'Actions'].map((heading) =>
                  <th key={heading} className="whitespace-nowrap px-3 py-3 font-bold">{heading}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-subtle">
                {documentRows.map((row) => <tr key={`${row.sourceKey}-${row.recordId}`} className="align-top">
                  <td className="px-3 py-3 font-bold text-black">{row.reference || '—'}</td>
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
                    </div>
                  </td>
                </tr>)}
              </tbody>
            </table>
          </TableScroll> : <EmptyState title="No documents available"
            description={`No documents were created in ${periodLabel(selectedYear, monthName)}${filters.search || filters.category || filters.department || filters.createdBy || filters.status ? ' matching these filters' : ''}.`} />}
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

    {(detailLoading || detail || detailError) && <Modal title={detail?.document?.reference ? `Archive document · ${detail.document.reference}` : 'Archive document'} size="xl"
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
                      ['Status', detail.document.status]
                    ].map(([label, value]) => <div key={label}>
                      <dt className="text-[10px] font-bold uppercase tracking-wide text-black">{label}</dt>
                      <dd className="mt-1 font-semibold text-black">{value || '—'}</dd>
                    </div>)}
                  </dl>
                </section>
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
    </Modal>}
  </div>;
}
