import { useEffect, useMemo, useState } from 'react';
import {
  ArrowDownToLine, ArrowUpFromLine, Boxes, ChevronDown, ChevronLeft, ChevronRight,
  Eye, FileBarChart, History, PackagePlus, Pencil, Plus, Search, Truck
} from 'lucide-react';
import Modal from '../ui/Modal.jsx';
import DownloadButton from '../ui/DownloadButton.jsx';
import PageCard, { EmptyState, ErrorMessage, FormActions } from '../ui/PageCard.jsx';
import StatusBadge from '../ui/StatusBadge.jsx';
import { dateLabel } from '../../utils/format.js';
import { primaryButtonClass, secondaryButtonClass } from './PortalUi.jsx';

const initialForm = {
  name: '', code: '', departmentId: '', subDepartmentId: '', description: '',
  supervisorId: '', stockKeeperId: '', status: 'Active'
};

function newTransactionKey() {
  return globalThis.crypto?.randomUUID?.()
    || `stock-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function departmentsFromStocks(stocks) {
  const departments = new Map();
  for (const stock of stocks) {
    const departmentId = Number(stock.departmentId);
    const current = departments.get(departmentId) || {
      id: departmentId, name: stock.department, subDepartments: []
    };
    if (!current.subDepartments.some((entry) => entry.id === Number(stock.subDepartmentId))) {
      current.subDepartments.push({ id: Number(stock.subDepartmentId), name: stock.subDepartment });
    }
    departments.set(departmentId, current);
  }
  return [...departments.values()].map((department) => ({
    ...department,
    subDepartments: department.subDepartments.sort((left, right) => left.name.localeCompare(right.name))
  })).sort((left, right) => left.name.localeCompare(right.name));
}

function SubStockForm({ options, initial, busy, onClose, onSubmit }) {
  const [form, setForm] = useState(initial || initialForm);
  const [error, setError] = useState('');
  const departments = options.departments || [];
  const selectedDepartment = departments.find((department) => String(department.id) === String(form.departmentId));
  const isInDepartmentFamily = (person) => {
    if (!person.departmentId || !form.subDepartmentId) return !person.departmentId;
    const subDepartmentId = Number(form.subDepartmentId);
    const parentId = Number(form.departmentId);
    return person.departmentId === subDepartmentId || person.parentId === subDepartmentId
      || person.departmentId === parentId || person.parentId === parentId;
  };
  const supervisors = (options.supervisors || []).filter(isInDepartmentFamily);
  const stockKeepers = (options.stockKeepers || []).filter(isInDepartmentFamily);

  async function submit(event) {
    event.preventDefault();
    setError('');
    try {
      await onSubmit({
        ...form,
        subDepartmentId: Number(form.subDepartmentId),
        supervisorId: form.supervisorId ? Number(form.supervisorId) : null,
        stockKeeperId: form.stockKeeperId ? Number(form.stockKeeperId) : null
      });
      onClose();
    } catch (exception) {
      setError(exception.message || 'The Sub-Stock could not be saved.');
    }
  }

  return <Modal title={initial ? 'Edit Sub-Stock' : 'Create Sub-Stock'} onClose={onClose}>
    <form onSubmit={submit} className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-xs font-bold">Sub-Stock Name
          <input required maxLength={150} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} className="field" />
        </label>
        <label className="text-xs font-bold">Unique Sub-Stock Code
          <input required maxLength={40} value={form.code} onChange={(event) => setForm({ ...form, code: event.target.value.toUpperCase() })} className="field" />
        </label>
        <label className="text-xs font-bold">Parent Department
          <select required value={form.departmentId} onChange={(event) => setForm({ ...form, departmentId: event.target.value, subDepartmentId: '' })} className="field">
            <option value="">Select a department</option>
            {departments.map((department) => <option key={department.id} value={department.id}>{department.name}</option>)}
          </select>
        </label>
        <label className="text-xs font-bold">Sub-Department
          <select required disabled={!selectedDepartment} value={form.subDepartmentId} onChange={(event) => setForm({ ...form, subDepartmentId: event.target.value })} className="field">
            <option value="">Select a Sub-Department</option>
            {selectedDepartment?.subDepartments.map((department) => <option key={department.id} value={department.id}>{department.name}</option>)}
          </select>
        </label>
        <label className="text-xs font-bold">Responsible Supervisor/Reviewer
          <select value={form.supervisorId} onChange={(event) => setForm({ ...form, supervisorId: event.target.value })} className="field">
            <option value="">Not assigned</option>
            {supervisors.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
          </select>
        </label>
        <label className="text-xs font-bold">Assigned Stock Keeper
          <select value={form.stockKeeperId} onChange={(event) => setForm({ ...form, stockKeeperId: event.target.value })} className="field">
            <option value="">Not assigned</option>
            {stockKeepers.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
          </select>
        </label>
        <label className="text-xs font-bold">Status
          <select value={form.status} onChange={(event) => setForm({ ...form, status: event.target.value })} className="field">
            <option>Active</option><option>Inactive</option>
          </select>
        </label>
        <label className="text-xs font-bold sm:col-span-2">Description
          <textarea maxLength={4000} rows={3} value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} className="field resize-y" />
        </label>
      </div>
      <ErrorMessage>{error}</ErrorMessage>
      <FormActions busy={busy} close={onClose} label={initial ? 'Save changes' : 'Create Sub-Stock'} />
    </form>
  </Modal>;
}

function InventoryItemForm({ busy, onClose, onSubmit }) {
  const [form, setForm] = useState({
    sku: '', name: '', category: '', unit: 'unit', reorderLevel: '10', unitCost: '0', storageLocation: ''
  });
  const [error, setError] = useState('');
  async function submit(event) {
    event.preventDefault();
    setError('');
    try {
      await onSubmit({
        ...form, reorderLevel: Number(form.reorderLevel), unitCost: Number(form.unitCost)
      });
      onClose();
    } catch (exception) {
      setError(exception.message || 'The inventory item could not be added.');
    }
  }
  return <Modal title="Add inventory item" onClose={onClose}>
    <form onSubmit={submit} className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-xs font-bold">SKU<input required maxLength={50} value={form.sku} onChange={(event) => setForm({ ...form, sku: event.target.value })} className="field" /></label>
        <label className="text-xs font-bold">Item name<input required maxLength={180} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} className="field" /></label>
        <label className="text-xs font-bold">Category<input required maxLength={100} value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value })} className="field" /></label>
        <label className="text-xs font-bold">Unit<input required maxLength={30} value={form.unit} onChange={(event) => setForm({ ...form, unit: event.target.value })} className="field" /></label>
        <label className="text-xs font-bold">Reorder level<input required min="0" type="number" step="1" value={form.reorderLevel} onChange={(event) => setForm({ ...form, reorderLevel: event.target.value })} className="field" /></label>
        <label className="text-xs font-bold">Unit cost<input required min="0" type="number" step="0.01" value={form.unitCost} onChange={(event) => setForm({ ...form, unitCost: event.target.value })} className="field" /></label>
        <label className="text-xs font-bold sm:col-span-2">Storage location<input maxLength={150} value={form.storageLocation} onChange={(event) => setForm({ ...form, storageLocation: event.target.value })} className="field" /></label>
      </div>
      <ErrorMessage>{error}</ErrorMessage>
      <FormActions busy={busy} close={onClose} label="Add item" />
    </form>
  </Modal>;
}

function InventoryOperationForm({ operation, stock, items, issueRequests, selectedItem, busy, onClose, onSubmit }) {
  const [idempotencyKey] = useState(newTransactionKey);
  const [form, setForm] = useState({
    itemId: selectedItem ? String(selectedItem.id) : '',
    requestItemId: '',
    quantity: '1',
    date: new Date().toISOString().slice(0, 10),
    source: '',
    receivedBy: '',
    comments: ''
  });
  const [error, setError] = useState('');
  const availableRequests = issueRequests.filter((request) =>
    request.requestStatus === 'Approved' && request.stockkeeperDecision === 'Accepted'
    && Number(request.outstandingQuantity) > 0
    && (!form.itemId || String(request.itemId) === form.itemId)
  );
  const selectedRequest = availableRequests.find((request) =>
    String(request.requestItemId) === String(form.requestItemId)
  );
  const selectedInventoryItem = items.find((item) => String(item.id) === form.itemId);

  async function submit(event) {
    event.preventDefault();
    setError('');
    try {
      await onSubmit({
        ...form,
        itemId: Number(form.itemId),
        requestItemId: form.requestItemId ? Number(form.requestItemId) : undefined,
        quantity: Number(form.quantity),
        idempotencyKey
      });
      onClose();
    } catch (exception) {
      setError(exception.message || 'The stock transaction could not be recorded.');
    }
  }

  return <Modal
    title={operation === 'in' ? `Stock In · ${stock.name}` : `Stock Out · ${stock.name}`}
    onClose={onClose}
  >
    <form onSubmit={submit} className="space-y-4">
      {operation === 'in' ? <>
        <label className="block text-xs font-bold">Sub-Stock item
          <select required value={form.itemId} onChange={(event) => setForm({ ...form, itemId: event.target.value })} className="field">
            <option value="">Select an item</option>
            {items.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.sku} · {item.quantity} {item.unit}</option>)}
          </select>
        </label>
      </> : <>
        <label className="block text-xs font-bold">Accepted stock request
          <select required value={form.requestItemId} onChange={(event) => {
            const request = availableRequests.find((line) => String(line.requestItemId) === event.target.value);
            setForm({
              ...form,
              requestItemId: event.target.value,
              itemId: request ? String(request.itemId) : '',
              quantity: request ? String(Math.min(request.outstandingQuantity, request.availableQuantity) || 1) : '1'
            });
          }} className="field">
            <option value="">Select an approved request item</option>
            {availableRequests.map((request) => <option key={request.requestItemId} value={request.requestItemId}>
              {request.reference} · {request.itemName} · {request.outstandingQuantity} {request.unit} outstanding
            </option>)}
          </select>
        </label>
        {!availableRequests.length && <p className="rounded-lg border border-brand p-3 text-xs text-black">
          There are no accepted, outstanding stock requests for this Sub-Stock.
        </p>}
      </>}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-xs font-bold">Quantity
          <input required min="1" max={operation === 'out'
            ? Math.min(selectedRequest?.outstandingQuantity || 0, selectedRequest?.availableQuantity || 0)
            : undefined}
            type="number" step="1" value={form.quantity}
            onChange={(event) => setForm({ ...form, quantity: event.target.value })} className="field" />
        </label>
        <label className="text-xs font-bold">Transaction date
          <input required type="date" value={form.date} onChange={(event) => setForm({ ...form, date: event.target.value })} className="field" />
        </label>
        {operation === 'in' ? <label className="text-xs font-bold sm:col-span-2">Source / supplier
          <input required maxLength={180} value={form.source} onChange={(event) => setForm({ ...form, source: event.target.value })} className="field" />
        </label> : <>
          <label className="text-xs font-bold sm:col-span-2">Received by
            <input required maxLength={150} value={form.receivedBy} onChange={(event) => setForm({ ...form, receivedBy: event.target.value })} className="field" />
          </label>
          {selectedInventoryItem && <p className="sm:col-span-2 text-xs text-black">
            {selectedInventoryItem.name} · Current balance {selectedInventoryItem.quantity} {selectedInventoryItem.unit}
          </p>}
        </>}
        <label className="text-xs font-bold sm:col-span-2">Comments
          <textarea maxLength={2000} rows={3} value={form.comments} onChange={(event) => setForm({ ...form, comments: event.target.value })} className="field resize-y" />
        </label>
      </div>
      <ErrorMessage>{error}</ErrorMessage>
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} className={secondaryButtonClass()}>Cancel</button>
        <button type="submit" disabled={busy || (operation === 'out' && !selectedRequest)} className={primaryButtonClass()}>
          {busy ? 'Recording…' : operation === 'in' ? 'Confirm Stock In' : 'Confirm Stock Out'}
        </button>
      </div>
    </form>
  </Modal>;
}

function InventoryItemDetails({ item, movements, title, onClose }) {
  const itemMovements = movements.filter((movement) => Number(movement.itemId) === Number(item.id));
  return <Modal title={`${title} · ${item.name}`} onClose={onClose}>
    <div className="space-y-4 text-xs">
      <dl className="grid gap-3 rounded-xl border border-brand p-4 sm:grid-cols-2">
        <div><dt className="text-black">Item Code</dt><dd className="mt-1 font-bold">{item.sku}</dd></div>
        <div><dt className="text-black">Category</dt><dd className="mt-1 font-bold">{item.category || '—'}</dd></div>
        <div><dt className="text-black">Unit</dt><dd className="mt-1 font-bold">{item.unit}</dd></div>
        <div><dt className="text-black">Available quantity</dt><dd className="mt-1 font-bold">{item.quantity}</dd></div>
        <div><dt className="text-black">Minimum stock level</dt><dd className="mt-1 font-bold">{item.reorderLevel}</dd></div>
        <div><dt className="text-black">Status</dt><dd className="mt-1"><StatusBadge value={item.status} /></dd></div>
        <div><dt className="text-black">Last Stock In</dt><dd className="mt-1 font-bold">{item.lastStockInDate ? dateLabel(item.lastStockInDate) : '—'}</dd></div>
        <div><dt className="text-black">Last Stock Out</dt><dd className="mt-1 font-bold">{item.lastStockOutDate ? dateLabel(item.lastStockOutDate) : '—'}</dd></div>
        <div className="sm:col-span-2"><dt className="text-black">Description</dt><dd className="mt-1">{item.description || 'Not recorded in the existing inventory model.'}</dd></div>
      </dl>
      <h3 className="flex items-center gap-2 font-bold"><History size={15} />Bin Card / Movement History</h3>
      {itemMovements.length ? <div className="max-h-72 overflow-auto rounded-lg border border-brand">
        <table className="w-full min-w-[600px] text-left">
          <thead className="sticky top-0 bg-white text-[10px] uppercase"><tr>
            {['Date', 'Type', 'Quantity', 'Reference', 'Responsible user', 'Balance'].map((column) =>
              <th key={column} className="px-3 py-2">{column}</th>)}
          </tr></thead>
          <tbody className="divide-y divide-subtle">{itemMovements.map((movement) => <tr key={movement.id}>
            <td className="px-3 py-2">{dateLabel(movement.movementAt)}</td>
            <td className="px-3 py-2">{movement.type} ({movement.direction})</td>
            <td className="px-3 py-2">{movement.quantity}</td>
            <td className="px-3 py-2">{movement.referenceNo || '—'}</td>
            <td className="px-3 py-2">{movement.responsibleUser || '—'}</td>
            <td className="px-3 py-2">{movement.balance}</td>
          </tr>)}</tbody>
        </table>
      </div> : <p className="rounded-lg border border-brand p-3 text-black">No movements recorded for this item.</p>}
      <div className="flex justify-end"><button type="button" onClick={onClose} className={secondaryButtonClass()}>Close</button></div>
    </div>
  </Modal>;
}

function SubStockCard({ stock, onOpen, onEdit }) {
  return <article className="group rounded-xl border border-brand bg-white p-5 transition duration-200 hover:-translate-y-0.5 hover:border-emerald-500 hover:shadow-lg">
    <div className="flex items-start justify-between gap-3">
      <button type="button" onClick={() => onOpen(stock)} className="text-left">
        <span className="block text-lg font-extrabold text-black">{stock.name}</span>
        <span className="mt-1 block font-mono text-xs text-black">{stock.code}</span>
      </button>
      <StatusBadge value={stock.status} />
    </div>
    <div className="mt-4 space-y-1 text-xs text-black">
      <p><span className="font-bold text-black">Department:</span> {stock.department || '—'}</p>
      <p><span className="font-bold text-black">Sub-Department:</span> {stock.subDepartment || '—'}</p>
    </div>
    <div className="mt-4 grid grid-cols-2 gap-3 border-t border-subtle pt-4 text-xs">
      <div><p className="text-black">Inventory items</p><p className="mt-1 text-lg font-extrabold tabular-nums">{Number(stock.itemCount || 0).toLocaleString()}</p></div>
      <div><p className="text-black">Available quantity</p><p className="mt-1 text-lg font-extrabold tabular-nums">{Number(stock.totalUnits || 0).toLocaleString()}</p></div>
      <div><p className="text-black">Low stock</p><p className="mt-1 font-bold tabular-nums">{Number(stock.lowStockItems || 0).toLocaleString()}</p></div>
      <div><p className="text-black">Out of stock</p><p className="mt-1 font-bold tabular-nums">{Number(stock.outOfStockItems || 0).toLocaleString()}</p></div>
    </div>
    <div className="mt-4 flex items-center justify-between gap-2">
      <button type="button" onClick={() => onOpen(stock)} className={primaryButtonClass()}>
        <Eye size={14} />View Stock
      </button>
      {onEdit && <button type="button" aria-label={`Edit ${stock.name}`} onClick={() => onEdit(stock)} className={secondaryButtonClass()}>
        <Pencil size={14} />Edit
      </button>}
    </div>
  </article>;
}

function Metric({ label, value, note, icon: Icon }) {
  return <div className="rounded-xl border border-brand bg-white p-4">
    <div className="flex items-start justify-between gap-2">
      <span className="text-[10px] font-bold uppercase tracking-wide text-black">{label}</span>
      <Icon size={16} className="text-black" />
    </div>
    <div className="mt-3 text-2xl font-extrabold tabular-nums">{Number(value || 0).toLocaleString()}</div>
    <div className="mt-1 text-[10px] text-black">{note}</div>
  </div>;
}

export default function StockManagementPage({ portalApi, readOnly = false, query = {} }) {
  const [options, setOptions] = useState({ departments: [], supervisors: [], stockKeepers: [] });
  const [overview, setOverview] = useState({ stats: {}, subStocks: [] });
  const [allSubStocks, setAllSubStocks] = useState([]);
  const [unassignedItems, setUnassignedItems] = useState([]);
  const [issueRequests, setIssueRequests] = useState([]);
  const [legacyTargets, setLegacyTargets] = useState({});
  const [filters, setFilters] = useState({
    search: '', departmentId: '', subDepartmentId: '', subStockId: '', status: ''
  });
  const [selected, setSelected] = useState(null);
  const [detail, setDetail] = useState({ items: [], movements: [] });
  const [detailLoading, setDetailLoading] = useState(false);
  const [operation, setOperation] = useState(null);
  const [itemDetails, setItemDetails] = useState(null);
  const [inventoryFilters, setInventoryFilters] = useState({
    search: '', category: '', status: readOnly && query.lowStock ? 'Low Stock' : ''
  });
  const [sort, setSort] = useState({ key: 'name', direction: 'asc' });
  const [itemPage, setItemPage] = useState(1);
  const [formStock, setFormStock] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [showItemForm, setShowItemForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [transfer, setTransfer] = useState({
    sourceItemId: '', destinationSubStockId: '', destinationItemId: '', quantity: '1', comments: ''
  });
  const [destinationItems, setDestinationItems] = useState([]);
  const [transferError, setTransferError] = useState('');
  const [transferMessage, setTransferMessage] = useState('');
  const [transferBusy, setTransferBusy] = useState(false);
  const department = options.departments.find((entry) => String(entry.id) === String(filters.departmentId));

  async function refresh() {
    setError('');
    try {
      const query = Object.fromEntries(Object.entries(filters).filter(([, value]) => value));
      if (readOnly) {
        const allStocks = await portalApi.getStockManagementOverview();
        const nextOverview = Object.keys(query).length
          ? await portalApi.getStockManagementOverview(query) : allStocks;
        const stocks = allStocks.subStocks || [];
        setOptions({ departments: departmentsFromStocks(stocks), supervisors: [], stockKeepers: [] });
        setOverview(nextOverview);
        setAllSubStocks(stocks);
        setUnassignedItems([]);
        setIssueRequests([]);
        return nextOverview;
      }
      const [nextOptions, nextOverview, allStocks, legacy] = await Promise.all([
        portalApi.getStockManagementOptions(),
        portalApi.getStockManagementOverview(query),
        portalApi.getStockManagementOverview(),
        portalApi.getStockManagementUnassignedItems()
      ]);
      setOptions(nextOptions);
      setOverview(nextOverview);
      setAllSubStocks(allStocks.subStocks || []);
      setUnassignedItems(legacy.items || []);
      return nextOverview;
    } catch (exception) {
      setError(exception.message || 'Stock Management data could not be loaded.');
      return null;
    }
  }

  useEffect(() => {
    refresh();
  }, [filters.search, filters.departmentId, filters.subDepartmentId, filters.subStockId, filters.status, readOnly]);

  useEffect(() => {
    let active = true;
    async function loadDetail() {
      if (!selected) {
        setDetail({ items: [], movements: [] });
        setIssueRequests([]);
        setDetailLoading(false);
        return;
      }
      setError('');
      setDetailLoading(true);
      try {
        const [items, movements, requests] = await Promise.all([
          portalApi.getSubStockItems(selected.id),
          portalApi.getSubStockMovements(selected.id),
          readOnly ? Promise.resolve({ requests: [] }) : portalApi.getSubStockIssueRequests(selected.id)
        ]);
        if (active) {
          setDetail({ items: items.items || [], movements: movements.movements || [] });
          setIssueRequests(requests.requests || []);
        }
      } catch (exception) {
        if (active) setError(exception.message || 'The selected Sub-Stock report could not be loaded.');
      } finally {
        if (active) setDetailLoading(false);
      }
    }
    loadDetail();
    return () => { active = false; };
  }, [selected?.id, portalApi, readOnly]);

  useEffect(() => {
    let active = true;
    async function loadDestinationItems() {
      if (readOnly || !transfer.destinationSubStockId) {
        setDestinationItems([]);
        return;
      }
      try {
        const result = await portalApi.getSubStockItems(transfer.destinationSubStockId);
        if (active) setDestinationItems(result.items || []);
      } catch (exception) {
        if (active) setTransferError(exception.message || 'Destination items could not be loaded.');
      }
    }
    loadDestinationItems();
    return () => { active = false; };
  }, [transfer.destinationSubStockId, readOnly]);

  useEffect(() => {
    setItemPage(1);
  }, [inventoryFilters.search, inventoryFilters.category, inventoryFilters.status]);

  const activeDestinations = useMemo(() => allSubStocks.filter((stock) =>
    stock.status === 'Active' && stock.id !== selected?.id
  ), [allSubStocks, selected?.id]);
  const sourceItem = detail.items.find((item) => String(item.id) === String(transfer.sourceItemId));
  const matchingDestinationItems = destinationItems.filter((item) => item.sku === sourceItem?.sku);
  const categories = [...new Set(detail.items.map((item) => item.category).filter(Boolean))].sort();
  const filteredItems = useMemo(() => {
    const search = inventoryFilters.search.trim().toLowerCase();
    const matches = detail.items.filter((item) => {
      const matchesSearch = !search
        || `${item.sku} ${item.name} ${item.category} ${item.description || ''}`.toLowerCase().includes(search);
      return matchesSearch
        && (!inventoryFilters.category || item.category === inventoryFilters.category)
        && (!inventoryFilters.status || item.status === inventoryFilters.status
          || (inventoryFilters.status === 'In Stock' && item.status === 'Available'));
    });
    const field = sort.key;
    return matches.sort((left, right) => {
      const a = left[field] ?? '';
      const b = right[field] ?? '';
      const comparison = typeof a === 'number' && typeof b === 'number'
        ? a - b
        : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
      return sort.direction === 'asc' ? comparison : -comparison;
    });
  }, [detail.items, inventoryFilters, sort]);
  const pageSize = 10;
  const pageCount = Math.max(1, Math.ceil(filteredItems.length / pageSize));
  const visibleItems = filteredItems.slice((itemPage - 1) * pageSize, itemPage * pageSize);

  useEffect(() => {
    if (itemPage > pageCount) setItemPage(pageCount);
  }, [itemPage, pageCount]);

  async function saveSubStock(payload) {
    setBusy(true);
    try {
      if (formStock) await portalApi.updateSubStock(formStock.id, payload);
      else await portalApi.createSubStock(payload);
      setFormStock(null);
      setShowForm(false);
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  async function assignLegacyItem(itemId) {
    const subStockId = Number(legacyTargets[itemId]);
    if (!subStockId) return;
    setBusy(true);
    try {
      await portalApi.assignLegacyStockItem(subStockId, itemId);
      setLegacyTargets((current) => ({ ...current, [itemId]: '' }));
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  async function submitTransfer(event) {
    event.preventDefault();
    setTransferError('');
    setTransferMessage('');
    setTransferBusy(true);
    try {
      const result = await portalApi.transferSubStock({
        sourceSubStockId: selected.id,
        destinationSubStockId: Number(transfer.destinationSubStockId),
        sourceItemId: Number(transfer.sourceItemId),
        destinationItemId: Number(transfer.destinationItemId),
        quantity: Number(transfer.quantity),
        comments: transfer.comments
      });
      setTransfer({ sourceItemId: '', destinationSubStockId: '', destinationItemId: '', quantity: '1', comments: '' });
      setTransferMessage(result.message || 'Transfer recorded.');
      const nextOverview = await refresh();
      const updated = (nextOverview?.subStocks || []).find((stock) => stock.id === selected.id);
      if (updated) setSelected(updated);
      const [items, movements, requests] = await Promise.all([
        portalApi.getSubStockItems(selected.id),
        portalApi.getSubStockMovements(selected.id),
        portalApi.getSubStockIssueRequests(selected.id)
      ]);
      setDetail({ items: items.items || [], movements: movements.movements || [] });
      setIssueRequests(requests.requests || []);
    } catch (exception) {
      setTransferError(exception.message || 'The stock transfer could not be recorded.');
    } finally {
      setTransferBusy(false);
    }
  }

  async function submitStockOperation(payload) {
    setBusy(true);
    try {
      if (operation.type === 'in') await portalApi.stockInSubStock(selected.id, payload);
      else await portalApi.stockOutSubStock(selected.id, payload);
      const [items, movements, requests] = await Promise.all([
        portalApi.getSubStockItems(selected.id),
        portalApi.getSubStockMovements(selected.id),
        portalApi.getSubStockIssueRequests(selected.id)
      ]);
      setDetail({ items: items.items || [], movements: movements.movements || [] });
      setIssueRequests(requests.requests || []);
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  function editSelectedSubStock() {
    setFormStock({
      ...selected,
      departmentId: selected.departmentId,
      subDepartmentId: selected.subDepartmentId,
      supervisorId: selected.assignments?.supervisors?.[0]?.id || '',
      stockKeeperId: selected.assignments?.stockKeepers?.[0]?.id || ''
    });
    setShowForm(true);
  }

  function returnToOverview() {
    setSelected(null);
    setItemDetails(null);
    setOperation(null);
    setFilters({ search: '', departmentId: '', subDepartmentId: '', subStockId: '', status: '' });
  }

  function sortBy(key) {
    setSort((current) => ({
      key,
      direction: current.key === key && current.direction === 'asc' ? 'desc' : 'asc'
    }));
  }

  const stats = overview.stats || {};
  const subStocks = overview.subStocks || [];
  const issueableRequestCount = issueRequests.filter((request) =>
    request.requestStatus === 'Approved' && request.stockkeeperDecision === 'Accepted'
    && Number(request.outstandingQuantity) > 0
  ).length;
  const exportParams = Object.fromEntries(Object.entries({
    search: selected ? inventoryFilters.search : filters.search,
    category: selected ? inventoryFilters.category : '',
    departmentId: filters.departmentId,
    subDepartmentId: filters.subDepartmentId,
    subStockId: selected?.id,
    lowStock: inventoryFilters.status === 'Low Stock' ? '1' : '',
    outOfStock: inventoryFilters.status === 'Out of Stock' ? '1' : ''
  }).filter(([, value]) => value));
  const sortColumns = [
    ['sku', 'Item Code'], ['name', 'Item Name'], ['category', 'Category'],
    ['description', 'Description'], ['unit', 'Unit'], ['quantity', 'Available Quantity'],
    ['reorderLevel', 'Minimum Stock Level'], ['status', 'Stock Status'],
    ['lastStockInDate', 'Last Stock In'], ['lastStockOutDate', 'Last Stock Out']
  ];
  const detailTotals = {
    items: detail.items.length,
    units: detail.items.reduce((total, item) => total + Number(item.quantity || 0), 0),
    low: detail.items.filter((item) => item.status === 'Low Stock').length,
    out: detail.items.filter((item) => item.status === 'Out of Stock').length
  };
  return <div className="space-y-5">
    {!selected && <PageCard
      title={readOnly ? 'Stock Overview' : 'Stock Management'}
      description={readOnly
        ? 'Read-only inventory balances across registered departments, Sub-Departments, and Sub-Stocks.'
        : 'Select a Sub-Stock to view and manage its independent inventory.'}
      action={readOnly
        ? <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold">Inventory</span>
          <DownloadButton exportKey="inventory" format="pdf" params={exportParams} />
          <DownloadButton exportKey="inventory" format="xlsx" params={exportParams} />
          <span className="ml-2 text-xs font-bold">Movements</span>
          <DownloadButton exportKey="inventoryMovements" format="pdf" params={exportParams} />
          <DownloadButton exportKey="inventoryMovements" format="xlsx" params={exportParams} />
        </div>
        : <button type="button" onClick={() => { setFormStock(null); setShowForm(true); }} className={primaryButtonClass()}>
          <Plus size={15} />Create Sub-Stock
        </button>}
    >
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
        <Metric label="Sub-Stocks" value={stats.subStockCount} note="Matching filters" icon={Boxes} />
        <Metric label="Active" value={stats.activeSubStocks} note="Available for transactions" icon={PackagePlus} />
        <Metric label="Inactive" value={stats.inactiveSubStocks} note="Preserved history" icon={Boxes} />
        <Metric label="Inventory items" value={stats.inventoryItems} note="Across matching Sub-Stocks" icon={PackagePlus} />
        <Metric label="Low stock" value={stats.lowStockItems} note="At or below reorder level" icon={FileBarChart} />
        <Metric label="Out of stock" value={stats.outOfStockItems} note="Zero available quantity" icon={Truck} />
      </div>
      <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <label className="relative text-xs font-bold"><span className="sr-only">Search Sub-Stocks</span>
          <Search size={14} className="absolute left-3 top-3 text-black" />
          <input value={filters.search} onChange={(event) => setFilters({ ...filters, search: event.target.value })} placeholder="Search Sub-Stock name or code" className="field pl-9" />
        </label>
        <select value={filters.departmentId} onChange={(event) => setFilters({ ...filters, departmentId: event.target.value, subDepartmentId: '' })} className="field">
          <option value="">All departments</option>{options.departments.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
        </select>
        <select disabled={!department} value={filters.subDepartmentId} onChange={(event) => setFilters({ ...filters, subDepartmentId: event.target.value })} className="field">
          <option value="">All Sub-Departments</option>{department?.subDepartments.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
        </select>
        <select value={filters.status} onChange={(event) => setFilters({ ...filters, status: event.target.value })} className="field">
          <option value="">All statuses</option><option>Active</option><option>Inactive</option>
        </select>
      </div>
      <ErrorMessage>{error}</ErrorMessage>
      {subStocks.length ? <div className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
        {subStocks.map((stock) => <SubStockCard key={stock.id} stock={stock}
          onOpen={(value) => {
            setDetail({ items: [], movements: [] });
            setIssueRequests([]);
            setDetailLoading(true);
            setSelected(value);
            setItemPage(1);
            setInventoryFilters((current) => ({
              search: '', category: '', status: readOnly ? current.status : ''
            }));
          }}
          onEdit={readOnly ? null : (value) => {
            setFormStock({
              ...value,
              departmentId: value.departmentId,
              subDepartmentId: value.subDepartmentId,
              supervisorId: value.assignments?.supervisors?.[0]?.id || '',
              stockKeeperId: value.assignments?.stockKeepers?.[0]?.id || ''
            });
            setShowForm(true);
          }} />)}
      </div> : <EmptyState title="No Sub-Stocks match these filters" description="Create a Sub-Stock linked to an existing Sub-Department, or change the search filters." />}
      {!readOnly && (overview.stockRequests || []).length > 0 && <details className="mt-5 rounded-lg border border-brand">
        <summary className="flex cursor-pointer items-center justify-between px-4 py-3 text-sm font-bold">
          <span>Stock request monitoring ({overview.stockRequests.length})</span><ChevronDown size={15} />
        </summary>
        <div className="overflow-x-auto border-t border-subtle">
          <table className="w-full min-w-[1050px] text-left text-xs">
            <thead className="bg-hover text-[10px] uppercase tracking-wide"><tr>
              {['Request', 'Status / decision', 'Sub-Stock', 'Requester', 'Item', 'Requested', 'Accepted', 'Issued', 'Available', 'Destination'].map((cell) =>
                <th key={cell} className="px-4 py-3 font-bold">{cell}</th>)}
            </tr></thead>
            <tbody className="divide-y divide-subtle">{overview.stockRequests.map((request) => {
              const status = request.requestStatus === 'Issued'
                ? Number(request.acceptedQuantity) < Number(request.requestedQuantity) ? 'Partially Fulfilled' : 'Completed'
                : request.stockkeeperDecision === 'Pending'
                  ? request.requestStatus === 'Approved' ? 'Sent to Stock Keeper' : 'Pending Review'
                  : request.stockkeeperDecision === 'Accepted' && Number(request.issuedQuantity) > 0
                    ? 'Partially Fulfilled'
                    : request.stockkeeperDecision === 'Accepted'
                      && Number(request.acceptedQuantity) < Number(request.requestedQuantity)
                      ? 'Partially Accepted' : request.stockkeeperDecision;
              return <tr key={request.requestItemId}>
                <td className="px-4 py-3 font-mono">{request.reference}</td>
                <td className="px-4 py-3">{status}</td>
                <td className="px-4 py-3 font-semibold">{request.subStockName}</td>
                <td className="px-4 py-3">{request.requester}</td>
                <td className="px-4 py-3">{request.itemName} <span className="font-mono">{request.sku}</span></td>
                <td className="px-4 py-3 tabular-nums">{request.requestedQuantity} {request.unit}</td>
                <td className="px-4 py-3 tabular-nums">{request.acceptedQuantity}</td>
                <td className="px-4 py-3 tabular-nums">{request.issuedQuantity}</td>
                <td className="px-4 py-3 tabular-nums">{request.availableQuantity}</td>
                <td className="px-4 py-3">{request.destination || '—'}</td>
              </tr>;
            })}</tbody>
          </table>
        </div>
      </details>}
      {(overview.recentMovements || []).length > 0 && <details className="mt-5 rounded-lg border border-brand">
        <summary className="flex cursor-pointer items-center justify-between px-4 py-3 text-sm font-bold">
          <span className="flex items-center gap-2"><History size={15} />Recent Stock In / Stock Out</span><ChevronDown size={15} />
        </summary>
        <div className="overflow-x-auto border-t border-subtle">
          <table className="w-full min-w-[900px] text-left text-xs">
            <thead className="bg-hover text-[10px] uppercase tracking-wide"><tr>
              {['Date', 'Sub-Stock', 'Department / Sub-Department', 'Item', 'Type', 'Quantity', 'Responsible user', 'Reference'].map((cell) =>
                <th key={cell} className="px-4 py-3 font-bold">{cell}</th>)}
            </tr></thead>
            <tbody className="divide-y divide-subtle">{overview.recentMovements.map((movement) => <tr key={movement.id}>
              <td className="px-4 py-3">{dateLabel(movement.movementAt)}</td><td className="px-4 py-3 font-semibold">{movement.subStockName}</td>
              <td className="px-4 py-3">{movement.department} / {movement.subDepartment}</td>
              <td className="px-4 py-3">{movement.itemName} <span className="font-mono">{movement.sku}</span></td>
              <td className="px-4 py-3">{movement.type} ({movement.direction})</td><td className="px-4 py-3 tabular-nums">{movement.quantity}</td>
              <td className="px-4 py-3">{movement.responsibleUser || '—'}</td><td className="px-4 py-3">{movement.referenceNo || '—'}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </details>}
      {!readOnly && unassignedItems.length > 0 && <details className="mt-3 rounded-lg border border-brand">
        <summary className="flex cursor-pointer items-center justify-between px-4 py-3 text-sm font-bold">
          <span>Existing inventory awaiting Sub-Stock assignment ({unassignedItems.length})</span><ChevronDown size={15} />
        </summary>
        <div className="border-t border-subtle p-4">
          <p className="mb-3 text-xs text-black">Assignment preserves the existing balance and unscoped transaction history. Items already linked to a Sub-Department can only be assigned within that Sub-Department.</p>
          <div className="overflow-x-auto rounded-lg border border-brand">
            <table className="w-full min-w-[780px] text-left text-xs">
              <thead className="bg-hover text-[10px] uppercase tracking-wide"><tr>
                {['Item', 'SKU', 'Department', 'On hand', 'Unassigned movements', 'Target Sub-Stock', 'Action'].map((cell) =>
                  <th key={cell} className="px-4 py-3 font-bold">{cell}</th>)}
              </tr></thead>
              <tbody className="divide-y divide-subtle">{unassignedItems.map((item) => {
                const eligibleStocks = allSubStocks.filter((stock) =>
                  stock.status === 'Active' && (!item.departmentId
                    || stock.subDepartmentId === item.departmentId || stock.departmentId === item.departmentId)
                );
                return <tr key={item.id}>
                  <td className="px-4 py-3 font-semibold">{item.name}</td><td className="px-4 py-3 font-mono">{item.sku}</td>
                  <td className="px-4 py-3">{item.department || 'Unassigned'}</td><td className="px-4 py-3 tabular-nums">{item.quantity} {item.unit}</td>
                  <td className="px-4 py-3 tabular-nums">{item.movementCount}</td>
                  <td className="px-4 py-3"><select value={legacyTargets[item.id] || ''} onChange={(event) =>
                    setLegacyTargets({ ...legacyTargets, [item.id]: event.target.value })
                  } className="field min-w-48">
                    <option value="">Select Sub-Stock</option>{eligibleStocks.map((stock) =>
                      <option key={stock.id} value={stock.id}>{stock.name} · {stock.code}</option>)}
                  </select></td>
                  <td className="px-4 py-3"><button type="button" disabled={busy || !legacyTargets[item.id]}
                    onClick={() => assignLegacyItem(item.id)} className={primaryButtonClass()}>Assign</button></td>
                </tr>;
              })}</tbody>
            </table>
          </div>
        </div>
      </details>}
    </PageCard>}

    {selected && <>
      <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-2 text-xs text-black">
        <button type="button" onClick={returnToOverview}
          className="inline-flex items-center gap-1 font-bold text-black hover:bg-emerald-50">
          <ChevronLeft size={15} />Back to All Sub-Stocks
        </button>
        <span aria-hidden="true">/</span><span>{readOnly ? 'Stock Overview' : 'Stock Management'}</span><span aria-hidden="true">/</span>
        <span>{selected.department}</span><span aria-hidden="true">/</span>
        <span>{selected.subDepartment}</span><span aria-hidden="true">/</span>
        <span className="font-bold">{selected.name}</span>
      </nav>
      <PageCard
        title={`${selected.name} · ${selected.code}`}
        description={`${selected.department} / ${selected.subDepartment} · ${selected.status} · ${detail.items.length} inventory items`}
        action={readOnly
          ? <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold">Sub-Stock reports</span>
            <DownloadButton exportKey="inventory" format="pdf" params={exportParams} />
            <DownloadButton exportKey="inventory" format="xlsx" params={exportParams} />
            <DownloadButton exportKey="inventoryMovements" format="pdf" params={exportParams} />
            <DownloadButton exportKey="inventoryMovements" format="xlsx" params={exportParams} />
          </div>
          : <div className="flex flex-wrap gap-2">
            {selected.status === 'Active' && <>
              <button type="button" onClick={() => setOperation({ type: 'in' })} className={primaryButtonClass()}>
                <ArrowDownToLine size={14} />Stock In
              </button>
              <button type="button" disabled={!issueableRequestCount}
                title={!issueableRequestCount ? 'No accepted request items are outstanding in this Sub-Stock.' : undefined}
                onClick={() => setOperation({ type: 'out' })} className={secondaryButtonClass()}>
                <ArrowUpFromLine size={14} />Stock Out
              </button>
            </>}
            <button type="button" onClick={() => document.getElementById('inventory-report')?.scrollIntoView({ behavior: 'smooth' })} className={secondaryButtonClass()}>
              <FileBarChart size={14} />Inventory Reports
            </button>
            <button type="button" onClick={() => document.getElementById('stock-movement-history')?.scrollIntoView({ behavior: 'smooth' })} className={secondaryButtonClass()}>
              <History size={14} />Movement History
            </button>
            {selected.status === 'Active' && <button type="button" onClick={() => setShowItemForm(true)} className={secondaryButtonClass()}>
              <Plus size={14} />Add item
            </button>}
            <button type="button" onClick={editSelectedSubStock} className={secondaryButtonClass()}><Pencil size={14} />Edit Sub-Stock</button>
          </div>}
      >
        <section id="inventory-report" className="grid gap-3 border-b border-subtle pb-5 sm:grid-cols-2 xl:grid-cols-4">
          <Metric label="Inventory items" value={detailTotals.items} note="In this Sub-Stock" icon={Boxes} />
          <Metric label="Available quantity" value={detailTotals.units} note="Current recorded units" icon={PackagePlus} />
          <Metric label="Low stock" value={detailTotals.low} note="At or below minimum level" icon={FileBarChart} />
          <Metric label="Out of stock" value={detailTotals.out} note="Zero available quantity" icon={Truck} />
        </section>
        <ErrorMessage>{error}</ErrorMessage>
        <section className="mt-5">
          <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h3 className="flex items-center gap-2 text-sm font-bold"><Boxes size={16} />Inventory Items</h3>
              <p className="mt-1 text-xs text-black">{filteredItems.length} matching item(s) · {detail.items.length} in this Sub-Stock</p>
            </div>
            <div className="grid w-full gap-2 sm:w-auto sm:grid-cols-3">
              <label className="relative text-xs font-bold"><span className="sr-only">Search inventory items</span>
                <Search size={14} className="absolute left-3 top-3 text-black" />
                <input value={inventoryFilters.search} onChange={(event) => setInventoryFilters({ ...inventoryFilters, search: event.target.value })}
                  placeholder="Search code, name, category" className="field pl-9" />
              </label>
              <select aria-label="Filter inventory category" value={inventoryFilters.category}
                onChange={(event) => setInventoryFilters({ ...inventoryFilters, category: event.target.value })} className="field">
                <option value="">All categories</option>{categories.map((category) => <option key={category}>{category}</option>)}
              </select>
              <select aria-label="Filter inventory status" value={inventoryFilters.status}
                onChange={(event) => setInventoryFilters({ ...inventoryFilters, status: event.target.value })} className="field">
                <option value="">All stock statuses</option>
                {readOnly ? <option>In Stock</option> : <option>Available</option>}
                <option>Low Stock</option><option>Out of Stock</option>
              </select>
            </div>
          </div>
          {detailLoading ? <p role="status" className="rounded-lg border border-brand p-4 text-xs">Loading this Sub-Stock inventory…</p>
            : visibleItems.length ? <div className="overflow-x-auto rounded-lg border border-brand">
            <table className="w-full min-w-[1450px] text-left text-xs">
              <thead className="bg-hover text-[10px] uppercase tracking-wide"><tr>
                {sortColumns.map(([key, label]) => <th key={key} className="whitespace-nowrap px-3 py-3">
                  <button type="button" onClick={() => sortBy(key)} className="inline-flex items-center gap-1 font-bold">
                    {label}<ChevronDown size={12} className={sort.key === key && sort.direction === 'desc' ? 'rotate-180' : ''} />
                  </button>
                </th>)}
                <th className="px-3 py-3 font-bold">Actions</th>
              </tr></thead>
              <tbody className="divide-y divide-subtle">{visibleItems.map((item) => <tr key={item.id} className="hover:bg-hover">
                <td className="whitespace-nowrap px-3 py-3 font-mono">{item.sku}</td>
                <td className="whitespace-nowrap px-3 py-3 font-bold">{item.name}</td>
                <td className="px-3 py-3">{item.category || '—'}</td>
                <td className="max-w-48 px-3 py-3">{item.description || '—'}</td>
                <td className="px-3 py-3">{item.unit || '—'}</td>
                <td className="px-3 py-3 font-bold tabular-nums">{item.quantity}</td>
                <td className="px-3 py-3 tabular-nums">{item.reorderLevel}</td>
                <td className="px-3 py-3"><StatusBadge value={readOnly && item.status === 'Available' ? 'In Stock' : item.status} /></td>
                <td className="whitespace-nowrap px-3 py-3">{item.lastStockInDate ? dateLabel(item.lastStockInDate) : '—'}</td>
                <td className="whitespace-nowrap px-3 py-3">{item.lastStockOutDate ? dateLabel(item.lastStockOutDate) : '—'}</td>
                <td className="px-3 py-3"><div className="flex gap-1">
                  <button type="button" aria-label={`View details for ${item.name}`}
                    onClick={() => setItemDetails({
                      item: readOnly && item.status === 'Available' ? { ...item, status: 'In Stock' } : item,
                      title: 'Item Details'
                    })} className={secondaryButtonClass()}>
                    <Eye size={13} />Details
                  </button>
                  <button type="button" aria-label={`View Bin Card for ${item.name}`}
                    onClick={() => setItemDetails({ item, title: 'Bin Card' })} className={secondaryButtonClass()}>
                    <History size={13} />Bin Card
                  </button>
                  {!readOnly && selected.status === 'Active' && <button type="button" aria-label={`Stock In ${item.name}`}
                    onClick={() => setOperation({ type: 'in', item })} className={secondaryButtonClass()}>
                    <ArrowDownToLine size={13} />
                  </button>}
                </div></td>
              </tr>)}</tbody>
            </table>
          </div> : <EmptyState title={detail.items.length ? 'No inventory items match these filters' : 'No inventory items in this Sub-Stock'}
            description={detail.items.length ? 'Change or clear the item filters.' : readOnly
              ? 'No inventory items are registered in this Sub-Stock.'
              : 'Add an item or assign an existing inventory record to this Sub-Stock.'} />}
          {filteredItems.length > pageSize && <div className="mt-3 flex items-center justify-between text-xs">
            <span>Page {itemPage} of {pageCount}</span>
            <div className="flex gap-2">
              <button type="button" disabled={itemPage <= 1} onClick={() => setItemPage((page) => page - 1)} className={secondaryButtonClass()}>
                <ChevronLeft size={14} />Previous
              </button>
              <button type="button" disabled={itemPage >= pageCount} onClick={() => setItemPage((page) => page + 1)} className={secondaryButtonClass()}>
                Next<ChevronRight size={14} />
              </button>
            </div>
          </div>}
        </section>

        {!readOnly && <section className="mt-6">
          <h3 className="mb-2 text-sm font-bold">Stock Request Monitoring</h3>
          <p className="mb-3 text-xs text-black">Read-only request and physical issue history for this Sub-Stock.</p>
          {issueRequests.length ? <div className="overflow-x-auto rounded-lg border border-brand">
            <table className="w-full min-w-[1150px] text-left text-xs">
              <thead className="bg-hover text-[10px] uppercase tracking-wide"><tr>
                {['Reference', 'Item', 'Requested', 'Accepted', 'Issued', 'Destination', 'Requester', 'Stock Keeper', 'Status', 'Comments'].map((cell) =>
                  <th key={cell} className="px-3 py-3 font-bold">{cell}</th>)}
              </tr></thead>
              <tbody className="divide-y divide-subtle">{issueRequests.map((request) => {
                const status = request.stockkeeperDecision === 'Rejected' || request.requestStatus === 'Rejected'
                  ? 'Rejected'
                  : request.stockkeeperDecision === 'Clarification' ? 'Returned for Clarification'
                    : request.requestStatus === 'Issued'
                      ? Number(request.acceptedQuantity) < Number(request.requestedQuantity) ? 'Partially Fulfilled' : 'Completed'
                      : Number(request.issuedQuantity) > 0 ? 'Partially Fulfilled'
                        : request.stockkeeperDecision === 'Accepted'
                          ? Number(request.acceptedQuantity) < Number(request.requestedQuantity) ? 'Partially Accepted' : 'Accepted'
                          : 'Pending Review';
                return <tr key={request.requestItemId}>
                  <td className="px-3 py-3 font-bold">{request.reference}</td>
                  <td className="px-3 py-3">{request.itemName} <span className="font-mono">{request.sku}</span></td>
                  <td className="px-3 py-3">{request.requestedQuantity} {request.unit}</td>
                  <td className="px-3 py-3">{request.acceptedQuantity} {request.unit}</td>
                  <td className="px-3 py-3">{request.issuedQuantity} {request.unit}</td>
                  <td className="px-3 py-3">{request.destination || '—'}</td>
                  <td className="px-3 py-3">{request.requester}</td>
                  <td className="px-3 py-3">{request.stockkeeper || 'Awaiting review'}</td>
                  <td className="px-3 py-3"><span className="rounded-full border border-brand px-2 py-1">{status}</span></td>
                  <td className="px-3 py-3">{request.rejectionReason || request.stockkeeperComments || request.requestComments || '—'}</td>
                </tr>;
              })}</tbody>
            </table>
          </div> : <EmptyState title="No stock requests" description="Requests for this Sub-Stock will appear here." />}
        </section>}

        {!readOnly && <form onSubmit={submitTransfer} className="mt-6 rounded-lg border border-brand p-4">
          <h3 className="mb-3 flex items-center gap-2 text-sm font-bold"><Truck size={16} />Authorized Sub-Stock transfer</h3>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
            <select required value={transfer.sourceItemId} onChange={(event) => setTransfer({ ...transfer, sourceItemId: event.target.value })} className="field">
              <option value="">Source item</option>{detail.items.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.sku} ({item.quantity})</option>)}
            </select>
            <select required value={transfer.destinationSubStockId} onChange={(event) => setTransfer({ ...transfer, destinationSubStockId: event.target.value, destinationItemId: '' })} className="field">
              <option value="">Destination Sub-Stock</option>{activeDestinations.map((stock) => <option key={stock.id} value={stock.id}>{stock.name} · {stock.subDepartment}</option>)}
            </select>
            <select required value={transfer.destinationItemId} onChange={(event) => setTransfer({ ...transfer, destinationItemId: event.target.value })} className="field">
              <option value="">Matching destination SKU</option>{matchingDestinationItems.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.sku} ({item.quantity})</option>)}
            </select>
            <input required min="1" type="number" step="1" value={transfer.quantity} onChange={(event) => setTransfer({ ...transfer, quantity: event.target.value })} aria-label="Transfer quantity" className="field" />
            <button type="submit" disabled={transferBusy} className={primaryButtonClass()}>{transferBusy ? 'Recording…' : 'Transfer stock'}</button>
          </div>
          <input maxLength={2000} value={transfer.comments} onChange={(event) => setTransfer({ ...transfer, comments: event.target.value })} placeholder="Comments / transfer reference (optional)" className="field mt-3" />
          <ErrorMessage>{transferError}</ErrorMessage>
          {transferMessage && <p role="status" className="mt-2 rounded-lg border border-reference/30 bg-reference/10 px-3 py-2 text-xs text-black">{transferMessage}</p>}
          {transfer.destinationSubStockId && sourceItem && !matchingDestinationItems.length && <p className="mt-2 text-xs text-black">The destination must already contain SKU {sourceItem.sku}. Add that item to the destination Sub-Stock before transferring.</p>}
        </form>}

        <section id="stock-movement-history" className="mt-6">
          <h3 className="mb-2 flex items-center gap-2 text-sm font-bold"><History size={16} />Stock Movement History / Bin Card</h3>
          {detail.movements.length ? <div className="overflow-x-auto rounded-lg border border-brand">
            <table className="w-full min-w-[850px] text-left text-xs">
              <thead className="bg-hover text-[10px] uppercase tracking-wide"><tr>
                {['Date', 'Item', 'Type', 'Quantity', 'Reference', 'Responsible user', 'Balance'].map((cell) => <th key={cell} className="px-4 py-3 font-bold">{cell}</th>)}
              </tr></thead>
              <tbody className="divide-y divide-subtle">{detail.movements.map((movement) => <tr key={movement.id}>
                <td className="px-4 py-3">{dateLabel(movement.movementAt)}</td>
                <td className="px-4 py-3">{movement.itemName} <span className="text-[10px]">{movement.sku}</span></td>
                <td className="px-4 py-3">{movement.type} ({movement.direction})</td>
                <td className="px-4 py-3 tabular-nums">{movement.quantity}</td>
                <td className="px-4 py-3">{movement.referenceNo || '—'}</td>
                <td className="px-4 py-3">{movement.responsibleUser || '—'}</td>
                <td className="px-4 py-3 tabular-nums">{movement.balance}</td>
              </tr>)}</tbody>
            </table>
          </div> : <p className="rounded-lg border border-brand p-4 text-xs text-black">No transactions recorded for this Sub-Stock.</p>}
        </section>
      </PageCard>
    </>}

    {operation && selected && <InventoryOperationForm
      operation={operation.type}
      stock={selected}
      items={detail.items}
      issueRequests={issueRequests}
      selectedItem={operation.item}
      busy={busy}
      onClose={() => setOperation(null)}
      onSubmit={submitStockOperation}
    />}
    {itemDetails && <InventoryItemDetails
      item={itemDetails.item}
      movements={detail.movements}
      title={itemDetails.title}
      onClose={() => setItemDetails(null)}
    />}

    {showForm && <SubStockForm
      options={options}
      initial={formStock}
      busy={busy}
      onClose={() => { setShowForm(false); setFormStock(null); }}
      onSubmit={saveSubStock}
    />}
    {showItemForm && selected && <InventoryItemForm
      busy={busy}
      onClose={() => setShowItemForm(false)}
      onSubmit={async (payload) => {
        setBusy(true);
        try {
          await portalApi.addSubStockItem(selected.id, payload);
          const nextOverview = await refresh();
          const updated = (nextOverview?.subStocks || []).find((stock) => stock.id === selected.id);
          if (updated) setSelected(updated);
          const [items, movements, requests] = await Promise.all([
            portalApi.getSubStockItems(selected.id),
            portalApi.getSubStockMovements(selected.id),
            portalApi.getSubStockIssueRequests(selected.id)
          ]);
          setDetail({ items: items.items || [], movements: movements.movements || [] });
          setIssueRequests(requests.requests || []);
        } finally {
          setBusy(false);
        }
      }}
    />}
  </div>;
}
