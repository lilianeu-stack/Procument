import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import ExcelJS from 'exceljs';
import sharp from 'sharp';
import pool from '../config/db.js';
import { dateFilterClause, parseDateFilter } from '../utils/dates.js';
import { withPortalIdentity } from '../utils/roles.js';
import { departmentFamilyIds, placeholderList } from '../utils/department-family.js';
import { hasApiPermission } from '../lib/route-permissions.js';
import { loadStockkeeperSubStockIds } from './stockkeeper-scope.js';
import { loadSupervisorSubStockIds } from './sub-stock-scope.js';
import { getSettings } from './settings.js';
import {
  RECEIVED_STATUS_GROUPS, REQUISITION_STATUS
} from '../utils/requisition-status.js';
import { REQUISITION_DISPLAY_SQL, requisitionDisplayReference } from '../utils/requisition-display.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOGO_CANDIDATES = [
  process.env.BRAND_LOGO_PATH,
  path.resolve(__dirname, '../../public/procurement-logo.png'),
  path.resolve(__dirname, '../../../frontend/public/procurement-logo.png'),
  path.resolve(__dirname, '../../../../frontend/public/procurement-logo.png')
].filter(Boolean);

const BRAND = {
  organization: 'Hope Haven',
  title: 'Procurement Management System',
  caption: 'PROCUREMENT & STORES'
};
const THEME = {
  brand: '#FFFFFF',
  surface: '#FFFFFF',
  ink: '#000000',
  border: '#000000',
  green: '#7CB342',
  // Palette sampled from the supplied design image: light page, white card,
  // deep teal masthead, navy/slate type and soft blue-grey table panels.
  page: '#F4F7F6',
  card: '#FFFFFF',
  teal: '#123D3A',
  navy: '#172A39',
  muted: '#475569',
  rule: '#CFD0D1',
  stripe: '#F8FAFC',
  stripeStrong: '#F1F5F9'
};
const XLSX_INK = 'FF000000';
const XLSX_HEADER_FILL = 'FFF2F2F2';
const XLSX_BORDER = 'FFD9D9D9';
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const rolesFor = (definition) => (Array.isArray(definition.role) ? definition.role : [definition.role]);

function assignedRoles(user) {
  const identity = withPortalIdentity(user);
  const roles = Array.isArray(identity?.roles) && identity.roles.length
    ? identity.roles : [identity?.role];
  return new Set(roles.filter(Boolean));
}

const EXPORT_DEFINITIONS = {
  requisitions: {
    label: 'Purchase Requisitions',
    role: ['admin'],
    requisitionColumn: 'Reference',
    dateFields: { created: 'r.created_at', submitted: 'r.submitted_at', approved: 'r.supervisor_decision_at', forwarded: 'r.forwarded_at', required: 'r.required_by' },
    defaultField: 'submitted',
    textFilters: [
      {
        key: 'search',
        clause: `(r.reference LIKE ? OR r.title LIKE ? OR u.name LIKE ? OR COALESCE(d.name, '') LIKE ?
          OR COALESCE(su.name, '') LIKE ? OR COALESCE(r.supervisor_decision, '') LIKE ? OR r.status LIKE ?)`
      },
      { key: 'status', clause: 'r.status = ?', exact: true }
    ],
    sortable: {
      reference: 'r.reference', requester: 'u.name', department: 'COALESCE(d.name, \'\')',
      status: 'r.status', submitted: 'COALESCE(r.submitted_at, r.created_at)'
    },
    sql: `
      SELECT r.id AS requisitionId, r.reference AS Reference, ${REQUISITION_DISPLAY_SQL},
        r.title AS Title, COALESCE(u.name, '—') AS Requester,
        COALESCE(d.name, '—') AS Department, r.status AS Status, r.priority AS Priority,
        COALESCE(r.required_by, '—') AS 'Required by',
        COALESCE(r.submitted_at, '—') AS 'Submitted at',
        COALESCE(r.supervisor_decision_at, '—') AS 'Approved at',
        COALESCE(r.forwarded_at, '—') AS 'Forwarded at'
      FROM requisitions r
      JOIN users u ON u.id = r.requester_id
      LEFT JOIN departments d ON d.id = r.department_id
      LEFT JOIN users su ON su.id = r.supervisor_id
      WHERE 1 = 1 {{dateFilter}}
      ORDER BY COALESCE(r.submitted_at, r.created_at) DESC`
  },
  receivedRequests: {
    label: 'Requests Received from Departments',
    role: 'procurement',
    requisitionColumn: 'Reference',
    dateFields: {
      forwarded: 'COALESCE(r.forwarded_at, r.hod_decision_at)', submitted: 'r.submitted_at', created: 'r.created_at',
      approved: 'r.supervisor_decision_at', required: 'r.required_by'
    },
    defaultField: 'forwarded',
    groupFilters: { statusGroup: RECEIVED_STATUS_GROUPS },
    sortable: {
      reference: 'r.reference', requester: 'u.name', department: 'COALESCE(d.name, \'\')',
      submitted: 'COALESCE(r.submitted_at, r.created_at)',
      submittedAt: 'COALESCE(r.submitted_at, r.created_at)',
      forwarded: 'COALESCE(r.forwarded_at, r.hod_decision_at)', status: 'r.status'
    },
    textFilters: [
      { key: 'reference', clause: 'r.reference LIKE ?' },
      { key: 'requester', clause: 'u.name LIKE ?' },
      { key: 'departmentQuery', clause: "COALESCE(d.name, '') LIKE ?" },
      { key: 'department', clause: 'd.name = ?', exact: true },
      { key: 'status', clause: 'r.status = ?', exact: true },
      {
        key: 'search',
        clause: "(r.reference LIKE ? OR r.title LIKE ? OR u.name LIKE ? OR COALESCE(d.name, '') LIKE ? OR r.justification LIKE ?)"
      }
    ],
    sql: `
      SELECT r.id AS requisitionId, r.reference AS Reference, ${REQUISITION_DISPLAY_SQL},
        r.title AS Title,
        COALESCE(d.name, '—') AS Department, u.name AS Requester,
        su.name AS 'Supervisor', COALESCE(fwd.name, routeHod.name) AS 'Forwarded by',
        r.status AS Status, COALESCE(r.submitted_at, '—') AS 'Submitted at',
        COALESCE(r.forwarded_at, r.hod_decision_at) AS 'Forwarded at',
        (SELECT COUNT(*) FROM requisition_items ri WHERE ri.requisition_id = r.id) AS 'Number of items'
      FROM requisitions r
      JOIN users u ON u.id = r.requester_id
      LEFT JOIN departments d ON d.id = r.department_id
      LEFT JOIN users su ON su.id = r.supervisor_id
      LEFT JOIN users fwd ON fwd.id = r.forwarded_by_supervisor
      LEFT JOIN users routeHod ON routeHod.id = r.hod_id
      WHERE ((r.forwarded_by_supervisor IS NOT NULL AND r.forwarded_at IS NOT NULL)
        OR (r.hod_decision = 'Approved' AND r.hod_destination = 'Procurement' AND r.hod_id IS NOT NULL)) {{dateFilter}}
      ORDER BY COALESCE(r.forwarded_at, r.hod_decision_at) DESC`
  },
  rfqs: {
    label: 'Requests for Quotation',
    role: 'procurement',
    requisitionColumn: 'Requisition',
    dateFields: { issued: 'f.issued_at', due: 'f.due_date', closed: 'f.closed_at', created: 'f.created_at' },
    defaultField: 'issued',
    sortable: { reference: 'f.reference', issued: 'COALESCE(f.issued_at, f.created_at)', due: 'f.due_date', status: 'f.status' },
    textFilters: [
      { key: 'reference', clause: 'f.reference LIKE ?' },
      { key: 'requisition', clause: '(r.reference LIKE ? OR r.title LIKE ?)' },
      {
        key: 'supplier',
        clause: `EXISTS (SELECT 1 FROM rfq_suppliers fsi JOIN suppliers si ON si.id = fsi.supplier_id
          WHERE fsi.rfq_id = f.id AND (si.name LIKE ? OR si.email LIKE ?))`
      },
      { key: 'status', clause: 'f.status = ?', exact: true }
    ],
    customFilters: {
      hasResponses: {
        yes: '(SELECT COUNT(*) FROM quotations qc WHERE qc.rfq_id = f.id) > 0',
        no: '(SELECT COUNT(*) FROM quotations qc WHERE qc.rfq_id = f.id) = 0'
      }
    },
    sql: `
      SELECT f.reference AS Reference, r.id AS requisitionId,
        r.reference AS Requisition, ${REQUISITION_DISPLAY_SQL}, f.status AS Status,
        COALESCE(f.issued_at, '—') AS 'Issued at', COALESCE(f.due_date, '—') AS 'Due date',
        COALESCE(f.closed_at, '—') AS 'Closed at', COUNT(DISTINCT fs.supplier_id) AS 'Suppliers invited',
        COUNT(DISTINCT q.id) AS Quotations
      FROM rfqs f JOIN requisitions r ON r.id = f.requisition_id
      LEFT JOIN rfq_suppliers fs ON fs.rfq_id = f.id
      LEFT JOIN quotations q ON q.rfq_id = f.id
      WHERE 1 = 1 {{dateFilter}}
      GROUP BY f.id ORDER BY COALESCE(f.issued_at, f.created_at) DESC`
  },
  purchaseOrders: {
    label: 'Purchase Orders',
    role: 'procurement',
    requisitionColumn: 'Requisition',
    dateFields: { created: 'p.created_at', approved: 'p.approved_at', delivery: 'p.delivery_date' },
    defaultField: 'created',
    groupFilters: {
      statusGroup: {
        'Pending approval': ['Pending approval'],
        Approved: ['Approved', 'Partially received', 'Received']
      }
    },
    textFilters: [
      { key: 'requisitionId', clause: 'f.requisition_id = ?', exact: true },
      { key: 'rfqId', clause: 'p.rfq_id = ?', exact: true }
    ],
    sortable: {
      reference: 'p.reference', supplier: 's.name', status: 'p.status',
      created: 'p.created_at', approved: 'p.approved_at'
    },
    sql: `
      SELECT p.reference AS Reference, r.id AS requisitionId,
        COALESCE(r.reference, '—') AS Requisition, ${REQUISITION_DISPLAY_SQL},
        COALESCE(f.reference, '—') AS RFQ, s.name AS Supplier,
        p.status AS Status, COALESCE(p.delivery_date, '—') AS 'Delivery date',
        COALESCE(p.approved_at, '—') AS 'Approved at', COALESCE(p.created_at, '—') AS 'Created at'
      FROM purchase_orders p
      JOIN suppliers s ON s.id = p.supplier_id
      LEFT JOIN rfqs f ON f.id = p.rfq_id
      LEFT JOIN requisitions r ON r.id = f.requisition_id
      WHERE 1 = 1 {{dateFilter}}
      ORDER BY p.created_at DESC`
  },
  goodsReceipts: {
    label: 'Goods Received Notes',
    role: 'procurement',
    dateFields: { received: 'g.received_at', expected: 'g.expected_at' },
    defaultField: 'received',
    sql: `
      SELECT g.reference AS Reference, COALESCE(p.reference, '—') AS 'Purchase order',
        g.source AS Source, u.name AS 'Received by',
        COALESCE(g.expected_at, '—') AS 'Expected at', g.received_at AS 'Received at',
        GROUP_CONCAT(CONCAT(i.name, ' × ', gi.quantity) SEPARATOR ', ') AS Items
      FROM goods_receipts g
      LEFT JOIN purchase_orders p ON p.id = g.purchase_order_id
      JOIN users u ON u.id = g.received_by
      JOIN goods_receipt_items gi ON gi.goods_receipt_id = g.id
      JOIN items i ON i.id = gi.item_id
      WHERE 1 = 1 {{dateFilter}}
      GROUP BY g.id ORDER BY g.received_at DESC`
  },
  // Finance "Reports" page: every payment request with its decisions.
  financePayments: {
    label: 'Finance Payment Report',
    role: ['finance'],
    dateFields: { received: 'pr.created_at', decided: 'pr.finance_decision_at', completed: 'pr.completed_at' },
    defaultField: 'received',
    sql: `
      SELECT pr.reference AS Reference,
        COALESCE(pr.title, '—') AS Title, COALESCE(d.name, '—') AS Department,
        COALESCE(requester.name, '—') AS 'Requested by',
        CASE WHEN pr.status = 'Finance Approved' THEN 'Finance Accepted' ELSE pr.status END AS Status,
        COALESCE(r.hod_decision, '—') AS 'HOD decision',
        CASE WHEN pr.finance_decision = 'Approved' THEN 'Accepted' ELSE COALESCE(pr.finance_decision, '—') END AS 'Finance decision',
        COALESCE(pr.payment_method, '—') AS 'Payment method', COALESCE(pr.amount_paid, 0) AS 'Amount paid',
        COALESCE(pr.created_at, '—') AS 'Received', COALESCE(pr.finance_decision_at, '—') AS 'Finance decision date',
        COALESCE(pr.completed_at, '—') AS 'Completed'
      FROM payment_requests pr
      LEFT JOIN requisitions r ON r.id = pr.requisition_id
      LEFT JOIN departments d ON d.id = pr.department_id
      LEFT JOIN users requester ON requester.id = pr.requester_id
      WHERE 1 = 1 {{dateFilter}}
      ORDER BY pr.created_at DESC`
  },
  pettyCashPayments: {
    label: 'Petty Cash Payment Report',
    role: ['petty_cash'],
    scope: 'petty-cash-officer',
    dateFields: { received: 'i.forwarded_at', accepted: 'i.accepted_at', required: 'i.required_payment_date', created: 'i.created_at' },
    defaultField: 'received',
    textFilters: [
      { key: 'status', clause: 'i.status = ?', exact: true },
      {
        key: 'search',
        clause: '(i.reference LIKE ? OR pr.reference LIKE ? OR pr.title LIKE ? OR i.recipient_name LIKE ? OR i.purpose LIKE ? OR d.name LIKE ? OR forwarder.name LIKE ?)'
      }
    ],
    sql: `
      SELECT i.reference AS Reference, pr.reference AS 'Payment request', COALESCE(pr.title, '—') AS Title,
        COALESCE(d.name, '—') AS Department, COALESCE(i.recipient_name, '—') AS Recipient,
        COALESCE(i.purpose, '—') AS Purpose, i.status AS Status, COALESCE(forwarder.name, '—') AS 'Sent by',
        COALESCE(i.forwarded_at, '—') AS Received, COALESCE(i.required_payment_date, '—') AS 'Required by',
        COALESCE(i.accepted_at, '—') AS Accepted,
        COALESCE((SELECT SUM(p.amount) FROM petty_cash_payments p WHERE p.instruction_id = i.id), 0) AS 'Amount paid',
        COALESCE((SELECT MAX(p.payment_date) FROM petty_cash_payments p WHERE p.instruction_id = i.id), '—') AS 'Paid on',
        COALESCE((SELECT GROUP_CONCAT(p.payment_reference ORDER BY p.id SEPARATOR ', ')
          FROM petty_cash_payments p WHERE p.instruction_id = i.id), '—') AS 'Payment references',
        COALESCE((SELECT GROUP_CONCAT(
          CONCAT(COALESCE(p.payment_method, '—'),
            CASE WHEN p.momo_identification_type IS NOT NULL
              THEN CONCAT(' (', p.momo_identification_type, ': ', p.momo_identification_value, ')')
              ELSE '' END)
          ORDER BY p.id SEPARATOR '; ')
          FROM petty_cash_payments p WHERE p.instruction_id = i.id), '—') AS 'Payment details'
      FROM petty_cash_instructions i
      JOIN payment_requests pr ON pr.id = i.payment_request_id
      LEFT JOIN departments d ON d.id = i.department_id
      LEFT JOIN users forwarder ON forwarder.id = i.forwarded_by
      WHERE 1 = 1 {{dateFilter}}
      ORDER BY i.forwarded_at DESC`
  },
  pettyCashPaymentRecords: {
    label: 'Petty Cash Payment Records',
    role: ['petty_cash'],
    scope: 'petty-cash-officer',
    dateFields: { payment: 'p.payment_date', recorded: 'p.created_at' },
    defaultField: 'payment',
    textFilters: [
      { key: 'status', clause: 'i.status = ?', exact: true },
      {
        key: 'search',
        clause: '(pr.reference LIKE ? OR i.reference LIKE ? OR requester.name LIKE ? OR p.recipient_name LIKE ? OR d.name LIKE ? OR p.payment_method LIKE ? OR p.momo_identification_value LIKE ? OR p.payment_reference LIKE ? OR paidBy.name LIKE ? OR p.remarks LIKE ?)'
      }
    ],
    summaryColumns: ['Amount'],
    sql: `
      SELECT p.payment_reference AS 'Payment reference', i.reference AS Instruction,
        pr.reference AS 'Payment request', COALESCE(p.recipient_name, i.recipient_name, '—') AS Recipient,
        COALESCE(requester.name, '—') AS 'Requested by', COALESCE(d.name, '—') AS Department,
        p.payment_date AS 'Payment date',
        COALESCE(p.payment_method, '—') AS 'Payment method',
        CASE WHEN p.momo_identification_type IS NOT NULL
          THEN CONCAT(p.momo_identification_type, ': ', p.momo_identification_value) ELSE '—' END AS 'MoMo identification',
        p.amount AS Amount, COALESCE(p.purpose, '—') AS Purpose,
        COALESCE(p.remarks, '—') AS Remarks, COALESCE(paidBy.name, '—') AS 'Paid by',
        p.created_at AS 'Recorded at'
      FROM petty_cash_payments p
      JOIN petty_cash_instructions i ON i.id = p.instruction_id
      LEFT JOIN payment_requests pr ON pr.id = COALESCE(p.payment_request_id, i.payment_request_id)
      LEFT JOIN users requester ON requester.id = pr.requester_id
      LEFT JOIN departments d ON d.id = i.department_id
      LEFT JOIN users paidBy ON paidBy.id = p.paid_by
      WHERE 1 = 1 {{dateFilter}}
      ORDER BY p.payment_date DESC, p.id DESC`
  },
  pettyCashLedger: {
    label: 'Petty Cash Ledger',
    role: ['petty_cash'],
    scope: 'petty-cash-ledger',
    dateFields: { created: 'l.created_at' },
    defaultField: 'created',
    textFilters: [
      {
        key: 'search',
        clause: '(l.reference LIKE ? OR i.reference LIKE ? OR p.payment_reference LIKE ? OR l.description LIKE ? OR l.entry_type LIKE ?)'
      }
    ],
    summaryColumns: ['Amount'],
    sql: `
      SELECT l.created_at AS Date, l.entry_type AS Type, l.direction AS Direction,
        l.amount AS Amount, COALESCE(l.reference, i.reference, p.payment_reference, '—') AS Reference,
        COALESCE(l.description, '—') AS Description, 'Not tracked' AS 'Recorded balance'
      FROM petty_cash_ledger l
      LEFT JOIN petty_cash_instructions i ON i.id = l.instruction_id
      LEFT JOIN petty_cash_payments p ON p.id = l.payment_id
      WHERE 1 = 1 {{dateFilter}}
      ORDER BY l.created_at DESC, l.id DESC`
  },
  pettyCashEmergencyRequests: {
    label: 'Petty Cash Emergency Requests',
    role: ['petty_cash'],
    scope: 'petty-cash-emergency-requester',
    requisitionColumn: 'Reference',
    displayReference: true,
    dateFields: { requested: 'pr.required_payment_date', created: 'pr.created_at' },
    defaultField: 'created',
    textFilters: [
      {
        key: 'search',
        clause: `(pr.reference LIKE ? OR pr.title LIKE ? OR pr.purpose LIKE ?
          OR approval.recipient_name LIKE ? OR approval.recipient_email LIKE ?
          OR approval.status LIKE ? OR pr.status LIKE ? OR approval.payment_method LIKE ?
          OR approval.momo_identification_value LIKE ?)`
      }
    ],
    customFilters: {
      approvalStatus: {
        Approved: "approval.status = 'Approved'",
        Rejected: "approval.status = 'Rejected'"
      }
    },
    sql: `
      SELECT pr.reference AS Reference, pr.created_at AS createdAt,
        (SELECT d.name FROM departments d
          WHERE d.id = COALESCE(pr.department_id, requester.department_id)) AS displayDepartment,
        (SELECT COUNT(*) FROM payment_requests rr
          WHERE rr.is_emergency = 1 AND rr.requester_id = pr.requester_id AND rr.id <= pr.id)
          AS displayDepartmentSequence,
        COALESCE(pr.title, '—') AS Title,
        COALESCE(pr.amount, 0) AS Amount, pr.currency AS Currency,
        COALESCE(pr.required_payment_date, '—') AS 'Date requested',
        COALESCE(approval.recipient_name, '—') AS Approver,
        COALESCE(approval.recipient_email, '—') AS 'Approver email',
        COALESCE(approval.status, 'Pending') AS 'Approval status',
        COALESCE(pr.status, '—') AS 'Payment status',
        COALESCE(pr.finance_decision, '—') AS 'Finance decision',
        COALESCE(pr.finance_reason, '—') AS 'Finance reason',
        COALESCE(pr.purpose, '—') AS Description,
        COALESCE(approval.payment_method, '—') AS 'Requested payment method',
        COALESCE((SELECT GROUP_CONCAT(
          CONCAT(
            DATE_FORMAT(p.payment_date, '%Y-%m-%d'), ': ',
            p.amount, ' ', pr.currency, ' via ',
            CASE
              WHEN p.payment_method = 'MoMo' AND p.momo_identification_type = 'PHONE_NUMBER'
                THEN CONCAT('MoMo (Phone: ', p.momo_identification_value, ')')
              WHEN p.payment_method = 'MoMo' AND p.momo_identification_type = 'MOMO_CODE'
                THEN CONCAT('MoMo (Code: ', p.momo_identification_value, ')')
              WHEN p.payment_method = 'In hand' AND COALESCE(p.handover_details, '') <> ''
                THEN CONCAT('In hand (', p.handover_details, ')')
              ELSE COALESCE(p.payment_method, 'Not recorded')
            END
          )
          ORDER BY p.payment_date, p.id SEPARATOR '; ')
          FROM petty_cash_payments p
          JOIN petty_cash_instructions i ON i.id = p.instruction_id
          WHERE i.payment_request_id = pr.id), '—') AS 'Payment method used'
      FROM payment_requests pr
      LEFT JOIN users requester ON requester.id = pr.requester_id
      LEFT JOIN emergency_payment_approval_requests approval
        ON approval.payment_request_id = pr.id
      WHERE pr.is_emergency = 1 {{dateFilter}}
      ORDER BY pr.created_at DESC, pr.id DESC`
  },
  invoices: {
    label: 'Invoices',
    role: ['finance', 'procurement'],
    dateFields: { submitted: 'i.submitted_at', approved: 'i.approved_at', paid: 'i.paid_at', due: 'i.due_date', created: 'i.created_at' },
    defaultField: 'submitted',
    sql: `
      SELECT i.reference AS Reference, p.reference AS 'Purchase order', s.name AS Supplier,
        i.amount AS Amount, i.status AS Status, COALESCE(i.invoice_date, '—') AS 'Invoice date',
        COALESCE(i.due_date, '—') AS 'Due date', COALESCE(i.submitted_at, '—') AS 'Submitted at',
        COALESCE(i.approved_at, '—') AS 'Approved at', COALESCE(i.paid_at, '—') AS 'Paid at'
      FROM invoices i
      JOIN purchase_orders p ON p.id = i.purchase_order_id
      JOIN suppliers s ON s.id = p.supplier_id
      WHERE 1 = 1 {{dateFilter}}
      ORDER BY COALESCE(i.submitted_at, i.created_at) DESC`
  },
  storeRequests: {
    label: 'Store Requests',
    role: ['storekeeper', 'procurement'],
    dateFields: { submitted: 'sr.submitted_at', approved: 'sr.approved_at', issued: 'sr.issued_at', required: 'sr.required_by', created: 'sr.created_at' },
    defaultField: 'submitted',
    sql: `
      SELECT sr.reference AS Reference, u.name AS Requester, COALESCE(d.name, '—') AS Department,
        sr.purpose AS Purpose, sr.status AS Status,
        COALESCE(sr.required_by, '—') AS 'Required by',
        COALESCE(sr.submitted_at, '—') AS 'Submitted at',
        COALESCE(sr.approved_at, '—') AS 'Approved at',
        COALESCE(sr.issued_at, '—') AS 'Issued at',
        GROUP_CONCAT(CONCAT(i.name, ' × ', sri.quantity) SEPARATOR ', ') AS Items
      FROM store_requests sr
      JOIN users u ON u.id = sr.requester_id
      LEFT JOIN departments d ON d.id = sr.department_id
      JOIN store_request_items sri ON sri.store_request_id = sr.id
      JOIN items i ON i.id = sri.item_id
      WHERE 1 = 1 {{dateFilter}}
      GROUP BY sr.id ORDER BY COALESCE(sr.submitted_at, sr.created_at) DESC`
  },
  inventory: {
    label: 'Inventory Catalogue',
    role: ['storekeeper', 'procurement'],
    dateFields: { updated: 'i.updated_at' },
    defaultField: 'updated',
    textFilters: [
      { key: 'search', clause: '(i.name LIKE ? OR i.sku LIKE ? OR i.category LIKE ? OR s.name LIKE ? OR s.code LIKE ? OR d.name LIKE ? OR p.name LIKE ?)' },
      { key: 'category', clause: 'i.category = ?', exact: true },
      { key: 'subStockId', clause: 'i.sub_stock_id = ?', exact: true },
      { key: 'departmentId', clause: 'p.id = ?', exact: true },
      { key: 'subDepartmentId', clause: 'd.id = ?', exact: true }
    ],
    customFilters: {
      lowStock: { true: 'i.quantity > 0 AND i.quantity <= i.reorder_level', 1: 'i.quantity > 0 AND i.quantity <= i.reorder_level' },
      outOfStock: { true: 'i.quantity = 0', 1: 'i.quantity = 0' }
    },
    sortable: {
      item: 'i.name', sku: 'i.sku', category: 'i.category',
      quantity: 'i.quantity', status: 'i.quantity', updated: 'i.updated_at'
    },
    sql: `
      SELECT COALESCE(s.name, 'Unassigned') AS 'Sub-Stock',
        COALESCE(s.code, '—') AS 'Sub-Stock code',
        COALESCE(p.name, '—') AS Department, COALESCE(d.name, '—') AS 'Sub-Department',
        i.sku AS SKU, i.name AS Item, i.category AS Category, i.unit AS Unit,
        i.quantity AS 'Quantity on hand', i.reorder_level AS 'Reorder level',
        CASE WHEN i.quantity = 0 THEN 'Out of stock'
          WHEN i.quantity <= i.reorder_level THEN 'Low stock' ELSE 'In stock' END AS Status,
        i.updated_at AS 'Updated at'
      FROM items i
      LEFT JOIN sub_stocks s ON s.id = i.sub_stock_id
      LEFT JOIN departments d ON d.id = s.department_id
      LEFT JOIN departments p ON p.id = d.parent_id
      WHERE 1 = 1 {{dateFilter}}
      ORDER BY i.name`
  },
  inventoryMovements: {
    label: 'Inventory Movements',
    role: ['storekeeper', 'procurement'],
    dateFields: { movement: 'COALESCE(m.movement_at, m.created_at)', created: 'm.created_at' },
    defaultField: 'movement',
    textFilters: [
      { key: 'search', clause: '(i.name LIKE ? OR i.sku LIKE ? OR i.category LIKE ? OR s.name LIKE ? OR s.code LIKE ? OR d.name LIKE ? OR p.name LIKE ?)' },
      { key: 'category', clause: 'i.category = ?', exact: true },
      { key: 'subStockId', clause: 'm.sub_stock_id = ?', exact: true },
      { key: 'departmentId', clause: 'p.id = ?', exact: true },
      { key: 'subDepartmentId', clause: 'd.id = ?', exact: true }
    ],
    customFilters: {
      transactionType: {
        In: "m.direction = 'In'",
        Out: "m.direction = 'Out'"
      }
    },
    sql: `
      SELECT COALESCE(s.name, 'Unassigned') AS 'Sub-Stock',
        COALESCE(s.code, '—') AS 'Sub-Stock code',
        COALESCE(p.name, '—') AS Department, COALESCE(d.name, '—') AS 'Sub-Department',
        m.id AS ID, i.sku AS SKU, i.name AS Item, m.movement_type AS Type, m.direction AS Direction,
        m.quantity AS Quantity, m.source AS Source, m.balance_after AS Balance,
        COALESCE(u.name, '—') AS 'Recorded by',
        COALESCE(m.movement_at, m.created_at) AS 'Movement at'
      FROM inventory_movements m
      JOIN items i ON i.id = m.item_id
      LEFT JOIN sub_stocks s ON s.id = m.sub_stock_id
      LEFT JOIN departments d ON d.id = s.department_id
      LEFT JOIN departments p ON p.id = d.parent_id
      LEFT JOIN users u ON u.id = m.user_id
      WHERE 1 = 1 {{dateFilter}}
      ORDER BY COALESCE(m.movement_at, m.created_at) DESC`
  },
  suppliers: {
    label: 'Suppliers',
    role: 'procurement',
    dateFields: { created: 's.created_at', updated: 's.updated_at' },
    defaultField: 'created',
    textFilters: [
      {
        key: 'search',
        clause: '(s.name LIKE ? OR COALESCE(s.contact_name, \'\') LIKE ? OR COALESCE(s.email, \'\') LIKE ? OR COALESCE(s.phone, \'\') LIKE ?)'
      }
    ],
    sortable: { supplier: 's.name', contact: 's.contact_name', status: 's.status', created: 's.created_at' },
    sql: `
      SELECT s.name AS Supplier, COALESCE(s.contact_name, '—') AS Contact,
        COALESCE(s.email, '—') AS Email, COALESCE(s.phone, '—') AS Phone,
        s.rating AS Rating, s.status AS Status, s.created_at AS 'Created at'
      FROM suppliers s
      WHERE 1 = 1 {{dateFilter}}
      ORDER BY s.name`
  },
  users: {
    label: 'User Accounts',
    role: 'admin',
    dateFields: { created: 'u.created_at', login: 'u.last_login_at', updated: 'u.updated_at' },
    defaultField: 'created',
    textFilters: [
      {
        key: 'search',
        clause: `(u.name LIKE ? OR u.email LIKE ? OR u.role LIKE ? OR COALESCE(d.name, '') LIKE ? OR COALESCE(u.phone, '') LIKE ?)`
      },
      { key: 'role', clause: 'u.role = ?', exact: true },
      { key: 'status', clause: "LOWER(IF(u.active, 'Active', 'Inactive')) = LOWER(?)", exact: true },
      { key: 'departmentId', clause: 'u.department_id = ?', exact: true }
    ],
    sortable: {
      name: 'u.name', role: 'u.role', department: 'COALESCE(d.name, \'\')',
      status: 'u.active', created: 'u.created_at'
    },
    sql: `
      SELECT u.name AS Name, u.email AS Email, u.role AS Role,
        COALESCE(d.name, '—') AS Department,
        IF(u.active, 'Active', 'Inactive') AS Status,
        u.created_at AS 'Created at', COALESCE(u.last_login_at, '—') AS 'Last login at'
      FROM users u LEFT JOIN departments d ON d.id = u.department_id
      WHERE 1 = 1 {{dateFilter}}
      ORDER BY u.name`
  },
  auditLogs: {
    label: 'Audit & Activity Log',
    role: 'admin',
    dateFields: { created: 'a.created_at' },
    defaultField: 'created',
    sql: `
      SELECT a.id AS ID, a.created_at AS Timestamp, COALESCE(u.name, 'System') AS Actor,
        a.action AS 'Activity type', a.entity_type AS 'Record type', a.entity_id AS 'Record ID',
        COALESCE(a.previous_status, '—') AS 'Previous status',
        COALESCE(a.new_status, '—') AS 'New status'
      FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
      WHERE 1 = 1 {{dateFilter}}
      ORDER BY a.created_at DESC, a.id DESC`
  },
  committeeMembers: {
    label: 'Procurement Committee Members',
    role: ['admin', 'procurement'],
    dateFields: { created: 'cm.created_at' },
    defaultField: 'created',
    textFilters: [
      { key: 'search', clause: '(cm.first_name LIKE ? OR cm.last_name LIKE ? OR cm.email LIKE ? OR cm.phone LIKE ?)' }
    ],
    sortable: { name: 'cm.last_name, cm.first_name', email: 'cm.email', created: 'cm.created_at' },
    sql: `
      SELECT CONCAT(cm.first_name, ' ', cm.last_name) AS Name, cm.email AS Email,
        COALESCE(cm.phone, '—') AS Phone, cm.created_at AS 'Created at'
      FROM procurement_committee_members cm
      WHERE 1 = 1 {{dateFilter}}
      ORDER BY cm.last_name, cm.first_name`
  },
  supervisorRequesters: {
    label: 'Department Users',
    role: 'supervisor',
    dateFields: { created: 'u.created_at' },
    defaultField: 'created',
    scope: 'supervisor-user',
    textFilters: [
      { key: 'search', clause: '(u.name LIKE ? OR u.email LIKE ? OR u.phone LIKE ?)' },
      { key: 'name', clause: 'u.name LIKE ?' },
      { key: 'email', clause: 'u.email LIKE ?' },
      { key: 'status', clause: "LOWER(IF(u.active, 'Active', 'Inactive')) = LOWER(?)", exact: true }
    ],
    sortable: { name: 'u.name', email: 'u.email', status: 'u.active' },
    sql: `
      SELECT u.name AS User, u.email AS Email, COALESCE(u.phone, '—') AS Phone,
        IF(u.active, 'Active', 'Inactive') AS Status,
        (SELECT COUNT(*) FROM requisitions r WHERE r.requester_id = u.id) AS Requests,
        u.created_at AS 'Created at'
      FROM users u
      WHERE u.active = TRUE {{dateFilter}}
      ORDER BY u.name`
  },
  supervisorStock: {
    label: 'Department Stock Overview',
    role: ['supervisor', 'approver', 'reviewer'],
    dateFields: { updated: 'i.updated_at' },
    defaultField: 'updated',
    scope: 'supervisor-stock',
    textFilters: [
      { key: 'search', clause: '(i.sku LIKE ? OR i.name LIKE ? OR i.category LIKE ?)' },
      { key: 'category', clause: 'i.category = ?', exact: true },
      {
        key: 'status',
        clause: `(CASE WHEN i.quantity = 0 THEN 'Out of Stock'
          WHEN i.quantity <= i.reorder_level THEN 'Low Stock' ELSE 'Available' END) = ?`,
        exact: true
      }
    ],
    sortable: { item: 'i.name', category: 'i.category', quantity: 'i.quantity', status: 'i.quantity' },
    sql: `
      SELECT i.sku AS SKU, i.name AS Item, i.category AS Category, i.unit AS Unit,
        i.quantity AS 'Quantity on hand', i.reorder_level AS 'Reorder level',
        (CASE WHEN i.quantity = 0 THEN 'Out of Stock'
          WHEN i.quantity <= i.reorder_level THEN 'Low Stock' ELSE 'Available' END) AS Status,
        i.updated_at AS 'Updated at'
      FROM items i
      WHERE 1 = 1 {{dateFilter}}
      ORDER BY i.category, i.name`
  },
  stockkeeperRequesters: {
    label: 'Requesters',
    role: 'storekeeper',
    dateFields: { created: 'u.created_at' },
    defaultField: 'created',
    textFilters: [
      { key: 'search', clause: '(u.name LIKE ? OR u.email LIKE ? OR u.phone LIKE ? OR d.name LIKE ?)' },
      { key: 'name', clause: 'u.name LIKE ?' },
      { key: 'email', clause: 'u.email LIKE ?' },
      { key: 'department', clause: 'd.name LIKE ?' },
      { key: 'departmentId', clause: 'u.department_id = ?', exact: true },
      { key: 'status', clause: "LOWER(IF(u.active, 'Active', 'Inactive')) = LOWER(?)", exact: true }
    ],
    sortable: {
      name: 'u.name', department: 'COALESCE(d.name, \'\')', status: 'u.active',
      issues: 'COALESCE(issueSummary.stockIssues, 0)'
    },
    sql: `
      SELECT u.name AS Requester, u.email AS Email, COALESCE(u.phone, '—') AS Phone,
        COALESCE(d.name, '—') AS Department, IF(u.active, 'Active', 'Inactive') AS Status,
        COALESCE(issueSummary.stockIssues, 0) AS 'Stock issues', u.created_at AS 'Created at'
      FROM users u LEFT JOIN departments d ON d.id = u.department_id
      LEFT JOIN (
        SELECT requester_id, COUNT(*) AS stockIssues FROM inventory_movements
        WHERE movement_type = 'Issue' AND direction = 'Out' GROUP BY requester_id
      ) issueSummary ON issueSummary.requester_id = u.id
      WHERE u.role IN ('supervisor', 'requestor') {{dateFilter}}
      ORDER BY u.name`
  },
  stockkeeperItems: {
    label: 'Stock Register',
    role: 'storekeeper',
    scope: 'stockkeeper-substocks',
    dateFields: { updated: 'i.updated_at' },
    defaultField: 'updated',
    textFilters: [
      { key: 'search', clause: '(i.name LIKE ? OR i.sku LIKE ? OR i.category LIKE ? OR COALESCE(d.name, \'\') LIKE ?)' }
    ],
    sortable: {
      item: 'i.name', category: 'i.category', location: 'COALESCE(d.name, \'\')',
      balance: 'i.quantity', status: 'i.quantity'
    },
    sql: `
      SELECT i.sku AS SKU, i.name AS Item, i.category AS Category,
        COALESCE(d.name, 'General storage') AS Location, i.unit AS Unit,
        i.quantity AS 'Current balance', i.reorder_level AS 'Minimum level',
        i.updated_at AS 'Updated at',
        CASE WHEN i.quantity = 0 THEN 'Out of stock'
          WHEN i.quantity <= i.reorder_level THEN 'Low stock' ELSE 'Available' END AS Status
      FROM items i LEFT JOIN departments d ON d.id = i.department_id
      WHERE 1 = 1 {{dateFilter}}
      ORDER BY i.name`
  },
  stockkeeperTransactions: {
    label: 'Stock Transactions',
    role: 'storekeeper',
    scope: 'stockkeeper-substocks',
    dateFields: { movement: 'COALESCE(m.movement_at, m.created_at)', created: 'm.created_at' },
    defaultField: 'movement',
    textFilters: [
      { key: 'itemId', clause: 'm.item_id = ?', exact: true },
      { key: 'requesterId', clause: 'm.requester_id = ?', exact: true },
      { key: 'search', clause: '(i.name LIKE ? OR i.sku LIKE ? OR m.reference_no LIKE ? OR m.source LIKE ?)' }
    ],
    customFilters: {
      issueOut: { true: "m.movement_type = 'Issue' AND m.direction = 'Out'" }
    },
    sortable: { date: 'COALESCE(m.movement_at, m.created_at)', item: 'i.name', type: 'm.movement_type' },
    sql: `
      SELECT i.sku AS SKU, i.name AS Item,
        COALESCE(m.movement_at, m.created_at) AS 'Transaction date',
        COALESCE(m.reference_no, m.source, '—') AS Reference,
        COALESCE(m.description, m.source, '—') AS Description,
        m.movement_type AS Type, m.quantity AS Quantity,
        m.balance_after AS Balance, COALESCE(u.name, '—') AS 'Updated by'
      FROM inventory_movements m
      JOIN items i ON i.id = m.item_id
      LEFT JOIN users u ON u.id = m.user_id
      WHERE m.sub_stock_id = i.sub_stock_id {{dateFilter}}
      ORDER BY COALESCE(m.movement_at, m.created_at) DESC, m.id DESC`
  },
  stockkeeperBinCard: {
    label: 'Bin Card',
    role: 'storekeeper',
    dateFields: { movement: 'COALESCE(m.movement_at, m.created_at)', created: 'm.created_at' },
    defaultField: 'movement',
    scope: 'bin-card-item',
    sql: `
      SELECT \`Item code\`, Item, Unit, Reference, Description,
        \`Transaction date\`, \`Stock in\`, \`Stock out\`, Balance, \`Updated by\`
      FROM (
        SELECT * FROM (
          SELECT i.sku AS 'Item code', i.name AS Item, i.unit AS Unit,
            'Opening balance' AS Reference, 'Opening balance' AS Description,
            '' AS 'Transaction date', '' AS 'Stock in', '' AS 'Stock out',
            (i.quantity - COALESCE(totals.netMovement, 0)) AS Balance,
            '' AS 'Updated by', 0 AS sortOrder
          FROM items i
          LEFT JOIN (
            SELECT item_id, sub_stock_id,
              SUM(CASE WHEN direction = 'In' THEN quantity ELSE -quantity END) AS netMovement
            FROM inventory_movements GROUP BY item_id, sub_stock_id
          ) totals ON totals.item_id = i.id AND totals.sub_stock_id = i.sub_stock_id
          WHERE i.id = ?
          UNION ALL
          SELECT i.sku, i.name, i.unit,
            COALESCE(m.reference_no, m.source, '—'),
            COALESCE(m.description, m.source, m.movement_type, '—'),
            COALESCE(m.movement_at, m.created_at),
            CASE WHEN m.direction = 'In' THEN m.quantity ELSE '' END,
            CASE WHEN m.direction = 'Out' THEN m.quantity ELSE '' END,
            m.balance_after, COALESCE(u.name, '—'), 1
          FROM inventory_movements m
          JOIN items i ON i.id = m.item_id
          LEFT JOIN users u ON u.id = m.user_id
          WHERE 1 = 1 {{dateFilter}} {{scopeFilter}}
        ) ledger
        ORDER BY sortOrder, \`Transaction date\`, Reference
      ) ordered`
  },
  stockkeeperStockIn: {
    label: 'Stock In',
    role: 'storekeeper',
    scope: 'stockkeeper-substocks',
    dateFields: { movement: 'COALESCE(m.movement_at, m.created_at)', created: 'm.created_at' },
    defaultField: 'movement',
    textFilters: [
      { key: 'itemId', clause: 'm.item_id = ?', exact: true },
      { key: 'departmentId', clause: 'COALESCE(m.department_id, i.department_id) = ?', exact: true },
      { key: 'category', clause: 'i.category LIKE ?' },
      { key: 'location', clause: 'i.storage_location LIKE ?' },
      { key: 'supplier', clause: 'm.source LIKE ?' },
      { key: 'search', clause: '(i.name LIKE ? OR i.sku LIKE ? OR m.reference_no LIKE ? OR m.source LIKE ? OR gr.reference LIKE ?)' }
    ],
    customFilters: {
      transactionType: {
        Receipt: "m.movement_type = 'Receipt'",
        Adjustment: "m.movement_type = 'Adjustment'"
      },
      receiptMethod: {
        Manual: "gr.receipt_method = 'manual'",
        Procurement: "gr.receipt_method = 'procurement'",
        Other: 'gr.id IS NULL'
      }
    },
    sortable: { date: 'COALESCE(m.movement_at, m.created_at)', item: 'i.name', quantity: 'm.quantity' },
    summaryColumns: ['Quantity'],
    sql: `
      SELECT i.sku AS 'Item code', i.name AS Item, i.category AS Category,
        COALESCE(d.name, 'Unassigned') AS Department,
        COALESCE(NULLIF(i.storage_location, ''), 'General storage') AS 'Storage location',
        COALESCE(i.unit, 'unit') AS Unit,
        COALESCE(m.reference_no, m.source, '—') AS Reference,
        gr.reference AS 'Goods receipt reference',
        gr.receipt_method AS 'Receipt method',
        gr.comments AS 'Receipt remarks',
        m.source AS Source, m.movement_type AS 'Transaction type',
        m.quantity AS Quantity, m.balance_after AS Balance,
        COALESCE(u.name, '—') AS 'Recorded by',
        COALESCE(m.movement_at, m.created_at) AS 'Transaction date'
      FROM inventory_movements m
      JOIN items i ON i.id = m.item_id
      LEFT JOIN goods_receipts gr ON gr.id = m.goods_receipt_id
      LEFT JOIN departments d ON d.id = COALESCE(m.department_id, i.department_id)
      LEFT JOIN users u ON u.id = m.user_id
      WHERE m.direction = 'In' AND m.sub_stock_id = i.sub_stock_id {{dateFilter}}
      ORDER BY COALESCE(m.movement_at, m.created_at) DESC, m.id DESC`
  },
  stockkeeperStockOut: {
    label: 'Stock Out',
    role: 'storekeeper',
    scope: 'stockkeeper-substocks',
    dateFields: { movement: 'COALESCE(m.movement_at, m.created_at)', created: 'm.created_at' },
    defaultField: 'movement',
    textFilters: [
      { key: 'itemId', clause: 'm.item_id = ?', exact: true },
      { key: 'departmentId', clause: 'COALESCE(m.department_id, i.department_id) = ?', exact: true },
      { key: 'requesterId', clause: 'm.requester_id = ?', exact: true },
      { key: 'search', clause: '(i.name LIKE ? OR i.sku LIKE ? OR m.reference_no LIKE ? OR m.source LIKE ?)' }
    ],
    customFilters: {
      transactionType: {
        Issue: "m.movement_type = 'Issue'",
        Adjustment: "m.movement_type = 'Adjustment'"
      }
    },
    sortable: { date: 'COALESCE(m.movement_at, m.created_at)', item: 'i.name', quantity: 'm.quantity' },
    summaryColumns: ['Quantity'],
    sql: `
      SELECT i.sku AS 'Item code', i.name AS Item,
        COALESCE(d.name, 'Unassigned') AS Department,
        COALESCE(i.unit, 'unit') AS Unit,
        COALESCE(m.reference_no, m.source, '—') AS Reference,
        COALESCE(req.name, '—') AS Requester,
        COALESCE(m.received_by, '—') AS 'Received by',
        m.movement_type AS 'Transaction type', m.quantity AS Quantity,
        m.balance_after AS 'Balance after', COALESCE(u.name, '—') AS 'Recorded by',
        COALESCE(m.movement_at, m.created_at) AS 'Transaction date'
      FROM inventory_movements m
      JOIN items i ON i.id = m.item_id
      LEFT JOIN departments d ON d.id = COALESCE(m.department_id, i.department_id)
      LEFT JOIN users req ON req.id = m.requester_id
      LEFT JOIN users u ON u.id = m.user_id
      WHERE m.direction = 'Out' AND m.sub_stock_id = i.sub_stock_id {{dateFilter}}
      ORDER BY COALESCE(m.movement_at, m.created_at) DESC, m.id DESC`
  },
  stockkeeperCurrentBalance: {
    label: 'Current Stock Balance',
    role: 'storekeeper',
    scope: 'stockkeeper-substocks',
    dateFields: { updated: 'i.updated_at' },
    defaultField: 'updated',
    textFilters: [
      { key: 'itemId', clause: 'i.id = ?', exact: true },
      { key: 'departmentId', clause: 'i.department_id = ?', exact: true },
      { key: 'search', clause: '(i.name LIKE ? OR i.sku LIKE ? OR i.category LIKE ? OR i.storage_location LIKE ?)' }
    ],
    customFilters: {
      status: {
        Available: 'i.quantity > i.reorder_level',
        'Low stock': 'i.quantity > 0 AND i.quantity <= i.reorder_level',
        'Out of stock': 'i.quantity = 0'
      }
    },
    sortable: { item: 'i.name', department: "COALESCE(d.name, '')", balance: 'i.quantity', updated: 'i.updated_at' },
    summaryColumns: ['Current balance', 'Minimum level'],
    sql: `
      SELECT i.sku AS 'Item code', i.name AS Item, i.category AS Category,
        COALESCE(d.name, 'Unassigned') AS Department,
        COALESCE(NULLIF(i.storage_location, ''), 'General storage') AS 'Storage location',
        COALESCE(i.unit, 'unit') AS Unit,
        i.quantity AS 'Current balance', i.reorder_level AS 'Minimum level',
        CASE WHEN i.quantity = 0 THEN 'Out of stock'
          WHEN i.quantity <= i.reorder_level THEN 'Low stock' ELSE 'Available' END AS Status,
        i.updated_at AS 'Last updated'
      FROM items i LEFT JOIN departments d ON d.id = i.department_id
      WHERE 1 = 1 {{dateFilter}}
      ORDER BY COALESCE(d.name, 'Unassigned'), i.storage_location, i.name`
  },
  stockkeeperDepartmentStock: {
    label: 'Department Stock',
    role: 'storekeeper',
    scope: 'stockkeeper-substocks',
    dateFields: { updated: 'i.updated_at' },
    defaultField: 'updated',
    textFilters: [
      { key: 'itemId', clause: 'i.id = ?', exact: true },
      {
        key: 'departmentId', clause: 'i.department_id = ?', exact: true,
        unassignedValue: 'unassigned', unassignedClause: 'i.department_id IS NULL'
      },
      { key: 'search', clause: '(i.name LIKE ? OR i.sku LIKE ? OR i.category LIKE ? OR i.storage_location LIKE ? OR d.name LIKE ?)' }
    ],
    sortable: { department: "COALESCE(d.name, '')", location: 'i.storage_location', item: 'i.name' },
    summaryColumns: ['Current balance', 'Minimum level'],
    sql: `
      SELECT i.sku AS 'Code', i.name AS Item, i.category AS Category,
        COALESCE(d.name, 'Unassigned') AS Department,
        COALESCE(NULLIF(i.storage_location, ''), 'General storage') AS 'Storage location',
        COALESCE(i.unit, 'unit') AS Unit,
        i.quantity - COALESCE(stockIn.total, 0) + COALESCE(stockOut.total, 0) AS Opening,
        COALESCE(stockIn.total, 0) AS 'Stock in', COALESCE(stockOut.total, 0) AS 'Stock out',
        i.quantity AS 'Current balance', i.reorder_level AS 'Minimum level',
        CASE WHEN i.quantity = 0 THEN 'Out of Stock'
          WHEN i.quantity <= i.reorder_level THEN 'Low Stock' ELSE 'Available' END AS Status,
        i.updated_at AS Updated
      FROM items i LEFT JOIN departments d ON d.id = i.department_id
      LEFT JOIN (
        SELECT item_id, SUM(quantity) AS total FROM inventory_movements
        WHERE direction = 'In' GROUP BY item_id
      ) stockIn ON stockIn.item_id = i.id
      LEFT JOIN (
        SELECT item_id, SUM(quantity) AS total FROM inventory_movements
        WHERE direction = 'Out' GROUP BY item_id
      ) stockOut ON stockOut.item_id = i.id
      WHERE 1 = 1 {{dateFilter}}
      ORDER BY COALESCE(d.name, 'Unassigned'), i.storage_location, i.name`
  },
  stockkeeperStockMovement: {
    label: 'Stock Movement',
    role: 'storekeeper',
    scope: 'stockkeeper-substocks',
    dateFields: { movement: 'COALESCE(m.movement_at, m.created_at)', created: 'm.created_at' },
    defaultField: 'movement',
    textFilters: [
      { key: 'itemId', clause: 'm.item_id = ?', exact: true },
      { key: 'departmentId', clause: 'COALESCE(m.department_id, i.department_id) = ?', exact: true },
      { key: 'search', clause: '(i.name LIKE ? OR i.sku LIKE ? OR m.reference_no LIKE ? OR m.source LIKE ?)' }
    ],
    customFilters: {
      transactionType: {
        Receipt: "m.movement_type = 'Receipt'",
        Issue: "m.movement_type = 'Issue'",
        Adjustment: "m.movement_type = 'Adjustment'"
      },
      direction: { In: "m.direction = 'In'", Out: "m.direction = 'Out'" }
    },
    sortable: { date: 'COALESCE(m.movement_at, m.created_at)', item: 'i.name', type: 'm.movement_type' },
    summaryColumns: ['Stock in', 'Stock out'],
    sql: `
      SELECT i.sku AS 'Item code', i.name AS Item,
        COALESCE(d.name, 'Unassigned') AS Department,
        COALESCE(m.reference_no, m.source, '—') AS Reference,
        COALESCE(m.description, m.source, m.movement_type, '—') AS Description,
        m.movement_type AS 'Transaction type',
        CASE WHEN m.direction = 'In' THEN m.quantity ELSE 0 END AS 'Stock in',
        CASE WHEN m.direction = 'Out' THEN m.quantity ELSE 0 END AS 'Stock out',
        m.balance_after AS Balance, COALESCE(u.name, '—') AS 'Recorded by',
        COALESCE(m.movement_at, m.created_at) AS 'Transaction date'
      FROM inventory_movements m
      JOIN items i ON i.id = m.item_id
      LEFT JOIN departments d ON d.id = COALESCE(m.department_id, i.department_id)
      LEFT JOIN users u ON u.id = m.user_id
      WHERE m.sub_stock_id = i.sub_stock_id {{dateFilter}}
      ORDER BY COALESCE(m.movement_at, m.created_at) DESC, m.id DESC`
  },
  stockkeeperLowStock: {
    label: 'Low Stock',
    role: 'storekeeper',
    scope: 'stockkeeper-substocks',
    dateFields: { updated: 'i.updated_at' },
    defaultField: 'updated',
    textFilters: [
      { key: 'itemId', clause: 'i.id = ?', exact: true },
      { key: 'departmentId', clause: 'i.department_id = ?', exact: true },
      { key: 'search', clause: '(i.name LIKE ? OR i.sku LIKE ? OR d.name LIKE ?)' }
    ],
    sortable: { item: 'i.name', department: "COALESCE(d.name, '')", balance: 'i.quantity' },
    summaryColumns: ['Current balance', 'Minimum level', 'Shortfall'],
    sql: `
      SELECT i.sku AS 'Item code', i.name AS Item,
        COALESCE(d.name, 'Unassigned') AS Department,
        COALESCE(i.unit, 'unit') AS Unit,
        i.quantity AS 'Current balance', i.reorder_level AS 'Minimum level',
        GREATEST(0, i.reorder_level - i.quantity) AS Shortfall,
        CASE WHEN i.quantity = 0 THEN 'Out of stock' ELSE 'Low stock' END AS Status,
        i.updated_at AS 'Last updated'
      FROM items i LEFT JOIN departments d ON d.id = i.department_id
      WHERE i.quantity <= i.reorder_level {{dateFilter}}
      ORDER BY i.quantity ASC, i.name`
  },
  stockkeeperDamagedGoods: {
    label: 'Damaged / Rejected Goods',
    role: 'storekeeper',
    scope: 'stockkeeper-substocks',
    dateFields: { received: 'gr.received_at', expected: 'gr.expected_at' },
    defaultField: 'received',
    textFilters: [
      { key: 'itemId', clause: 'gri.item_id = ?', exact: true },
      { key: 'departmentId', clause: 'gri.department_id = ?', exact: true },
      { key: 'supplierId', clause: 'p.supplier_id = ?', exact: true },
      { key: 'search', clause: '(i.name LIKE ? OR i.sku LIKE ? OR gr.reference LIKE ? OR s.name LIKE ?)' }
    ],
    sortable: { date: 'gr.received_at', item: 'i.name', damaged: 'gri.damaged_quantity' },
    summaryColumns: ['Delivered quantity', 'Accepted quantity', 'Damaged/rejected quantity'],
    sql: `
      SELECT gr.reference AS 'Receipt reference', p.reference AS 'Purchase order',
        COALESCE(s.name, gr.source) AS Supplier,
        i.sku AS 'Item code', i.name AS Item,
        COALESCE(gri.delivered_quantity, gri.quantity + gri.damaged_quantity) AS 'Delivered quantity',
        gri.quantity AS 'Accepted quantity',
        gri.damaged_quantity AS 'Damaged/rejected quantity',
        COALESCE(gri.condition, '—') AS 'Condition',
        COALESCE(gri.comments, gr.comments, '—') AS Comments,
        gr.received_at AS 'Received at'
      FROM goods_receipt_items gri
      JOIN goods_receipts gr ON gr.id = gri.goods_receipt_id
      JOIN items i ON i.id = gri.item_id
      LEFT JOIN purchase_orders p ON p.id = gr.purchase_order_id
      LEFT JOIN suppliers s ON s.id = p.supplier_id
      WHERE gri.damaged_quantity > 0 {{dateFilter}}
      ORDER BY gr.received_at DESC, gri.id DESC`
  },
  stockkeeperSupplierDeliveries: {
    label: 'Supplier Delivery / Receiving',
    role: 'storekeeper',
    scope: 'stockkeeper-substocks',
    dateFields: { received: 'gr.received_at', expected: 'gr.expected_at' },
    defaultField: 'received',
    textFilters: [
      { key: 'itemId', clause: 'gri.item_id = ?', exact: true },
      { key: 'departmentId', clause: 'gri.department_id = ?', exact: true },
      { key: 'supplierId', clause: 'p.supplier_id = ?', exact: true },
      { key: 'search', clause: '(gr.reference LIKE ? OR p.reference LIKE ? OR s.name LIKE ? OR i.name LIKE ?)' }
    ],
    sortable: { date: 'gr.received_at', supplier: "COALESCE(s.name, gr.source)", item: 'i.name' },
    summaryColumns: ['Delivered quantity', 'Accepted quantity', 'Damaged/rejected quantity'],
    sql: `
      SELECT gr.reference AS 'Receipt reference', p.reference AS 'Purchase order',
        COALESCE(s.name, gr.source) AS Supplier,
        COALESCE(rec.name, '—') AS 'Received by',
        gr.expected_at AS 'Expected at', gr.received_at AS 'Received at',
        i.sku AS 'Item code', i.name AS Item,
        COALESCE(gri.delivered_quantity, gri.quantity + gri.damaged_quantity) AS 'Delivered quantity',
        gri.quantity AS 'Accepted quantity',
        gri.damaged_quantity AS 'Damaged/rejected quantity',
        COALESCE(d.name, 'Unassigned') AS Department,
        COALESCE(NULLIF(gri.storage_location, ''), 'General storage') AS 'Storage location',
        COALESCE(gr.comments, '—') AS Comments
      FROM goods_receipts gr
      JOIN goods_receipt_items gri ON gri.goods_receipt_id = gr.id
      JOIN items i ON i.id = gri.item_id
      LEFT JOIN purchase_orders p ON p.id = gr.purchase_order_id
      LEFT JOIN suppliers s ON s.id = p.supplier_id
      LEFT JOIN users rec ON rec.id = gr.received_by
      LEFT JOIN departments d ON d.id = gri.department_id
      WHERE 1 = 1 {{dateFilter}}
      ORDER BY gr.received_at DESC, gri.id DESC`
  }
};

const RECORD_QUERIES = {
  requisition: {
    roles: ['admin', 'procurement', 'supervisor', 'requestor'],
    label: 'Purchase Requisition',
    sql: `
      SELECT r.id, r.requester_id AS requesterId, r.reference, r.title, r.location,
        r.justification, r.budget_code AS budgetCode,
        r.priority, r.required_by AS requiredBy, r.status,
        r.request_type AS requestType,
        r.submitted_at AS submittedAt, r.forwarded_at AS forwardedAt,
        r.supervisor_decision AS supervisorDecision,
        r.supervisor_decision_at AS supervisorDecisionAt,
        r.supervisor_signature AS supervisorSignature,
        r.supervisor_notes AS supervisorNotes,
        r.procurement_decision_at AS procurementDecisionAt,
        r.completed_at AS completedAt, r.created_at AS createdAt,
        (SELECT COUNT(*) FROM requisitions rr
          WHERE rr.requester_id = r.requester_id
            AND rr.department_id <=> r.department_id
            AND rr.id <= r.id) AS departmentSequence,
        u.name AS requester, u.department_id AS requesterDepartmentId,
        d.name AS department, su.name AS supervisorName,
        fwd.name AS forwardedByName, su.department_id AS supervisorDepartmentId,
        COUNT(ri.id) AS itemCount
      FROM requisitions r
      JOIN users u ON u.id = r.requester_id
      LEFT JOIN departments d ON d.id = r.department_id
      LEFT JOIN users su ON su.id = r.supervisor_id
      LEFT JOIN users fwd ON fwd.id = r.forwarded_by_supervisor
      LEFT JOIN requisition_items ri ON ri.requisition_id = r.id
      WHERE r.id = ? GROUP BY r.id`,
    itemsSql: `
      SELECT ri.item_name AS Item, COALESCE(ri.description, '') AS Description,
        COALESCE(ri.remarks, '') AS Remarks,
        ri.quantity AS Quantity, ri.unit AS Unit
      FROM requisition_items ri WHERE ri.requisition_id = ? ORDER BY ri.id`,
    activitySql: `
      SELECT a.action AS Action, COALESCE(u.name, 'System') AS Actor,
        a.created_at AS 'Timestamp', a.previous_status AS 'Previous status',
        a.new_status AS 'New status'
      FROM requisition_activity a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.requisition_id = ? ORDER BY a.created_at, a.id`
  },
  // The Finance payment request with every field the detail page shows.
  paymentRequest: {
    roles: ['admin', 'finance', 'approver'],
    label: 'Payment Request',
    requisitionDisplay: true,
    sql: `
      SELECT pr.id, pr.hod_id AS hodId, pr.requisition_id AS requisitionId,
        pr.reference, pr.original_document_ref AS originalDocumentRef,
        pr.title, d.name AS department, requester.name AS requester,
        pr.recipient_name AS recipient, pr.purpose AS paymentPurpose,
        pr.amount, pr.currency,
        CASE WHEN pr.status = 'Finance Approved' THEN 'Finance Accepted' ELSE pr.status END AS status,
        pr.created_at AS receivedAt,
        r.hod_decision AS hodDecision, r.hod_decision_at AS hodDecisionAt,
        hod.name AS hodReviewer, COALESCE(r.hod_comments, r.hod_rejection_reason) AS hodComments,
        CASE WHEN pr.finance_decision = 'Approved' THEN 'Accepted' ELSE pr.finance_decision END AS financeDecision,
        finance.name AS financeReviewer,
        COALESCE(pr.finance_reason, pr.finance_comments) AS financeComments,
        pr.payment_method AS paymentMethod, pr.bank_name AS bankName,
        pr.bank_transfer_number AS bankTransferNumber,
        forwarder.name AS forwardedByName, pr.amount_paid AS amountPaid,
        (SELECT u.name FROM payment_activity pa JOIN users u ON u.id = pa.user_id
          WHERE pa.payment_request_id = pr.id
            AND pa.action IN ('Payment completed by bank transfer', 'Payment confirmed', 'Partial payment confirmed')
          ORDER BY pa.id DESC LIMIT 1) AS paidBy,
        pr.completed_at AS completedAt,
        ${REQUISITION_DISPLAY_SQL}
      FROM payment_requests pr
      LEFT JOIN requisitions r ON r.id = pr.requisition_id
      LEFT JOIN departments d ON d.id = pr.department_id
      LEFT JOIN users requester ON requester.id = pr.requester_id
      LEFT JOIN users hod ON hod.id = pr.hod_id
      LEFT JOIN users finance ON finance.id = pr.finance_decided_by
      LEFT JOIN users forwarder ON forwarder.id = pr.forwarded_to_petty_cash_by
      WHERE pr.id = ?`,
    itemsSql: `
      SELECT ri.item_name AS Item, COALESCE(ri.description, '') AS Description,
        ri.quantity AS Quantity, ri.unit AS Unit
      FROM requisition_items ri
      JOIN payment_requests pr ON pr.requisition_id = ri.requisition_id
      WHERE pr.id = ? ORDER BY ri.id`,
    activitySql: `
      SELECT CASE WHEN a.action = 'Finance Approved' THEN 'Finance Accepted' ELSE a.action END AS Action,
        COALESCE(u.name, 'System') AS Actor,
        COALESCE(a.user_role, '') AS Role, a.created_at AS 'Timestamp',
        CASE WHEN a.previous_status = 'Finance Approved' THEN 'Finance Accepted' ELSE COALESCE(a.previous_status, '') END AS 'Previous status',
        CASE WHEN a.new_status = 'Finance Approved' THEN 'Finance Accepted' ELSE COALESCE(a.new_status, '') END AS 'New status',
        COALESCE(a.comments, '') AS Comments
      FROM payment_activity a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.payment_request_id = ? ORDER BY a.created_at, a.id`
  },
  pettyCashInstruction: {
    roles: ['admin', 'finance', 'petty_cash'],
    label: 'Petty Cash Payment Record',
    requisitionDisplay: true,
    sql: `
      SELECT i.id, i.assigned_to AS assignedToId, pr.requisition_id AS requisitionId,
        i.reference, pr.original_document_ref AS originalDocumentRef,
        pr.title, d.name AS department, requester.name AS requester,
        i.recipient_name AS recipient, i.purpose AS paymentPurpose,
        i.amount, i.currency, pr.status AS status,
        assignee.name AS paidBy,
        COALESCE(pr.completed_at,
          (SELECT MAX(p.created_at) FROM petty_cash_payments p WHERE p.instruction_id = i.id)) AS confirmedAt,
        ${REQUISITION_DISPLAY_SQL}
      FROM petty_cash_instructions i
      JOIN payment_requests pr ON pr.id = i.payment_request_id
      LEFT JOIN requisitions r ON r.id = pr.requisition_id
      LEFT JOIN departments d ON d.id = COALESCE(i.department_id, pr.department_id)
      LEFT JOIN users requester ON requester.id = pr.requester_id
      LEFT JOIN users assignee ON assignee.id = i.assigned_to
      WHERE i.id = ?`,
    itemsSql: `
      SELECT ri.item_name AS Item, COALESCE(ri.description, '') AS Description,
        ri.quantity AS Quantity, ri.unit AS Unit
      FROM requisition_items ri
      JOIN payment_requests pr ON pr.requisition_id = ri.requisition_id
      JOIN petty_cash_instructions i ON i.payment_request_id = pr.id
      WHERE i.id = ? ORDER BY ri.id`,
    paymentsSql: `
      SELECT p.payment_date AS 'Payment date', p.payment_reference AS Reference,
        p.payment_method AS 'Payment method',
        COALESCE(p.momo_identification_type, '') AS 'MoMo identification type',
        COALESCE(p.momo_identification_value, '') AS 'MoMo identification value',
        p.amount AS Amount, COALESCE(p.recipient_name, '') AS Recipient
      FROM petty_cash_payments p
      WHERE p.instruction_id = ? ORDER BY p.payment_date, p.id`
  },
  storeRequest: {
    roles: ['admin', 'storekeeper'],
    label: 'Store Request',
    sql: `
      SELECT sr.id, sr.reference, sr.purpose, sr.status, sr.required_by AS requiredBy,
        sr.submitted_at AS submittedAt, sr.approved_at AS approvedAt,
        sr.issued_at AS issuedAt, sr.created_at AS createdAt,
        u.name AS requester, u.department_id AS requesterDepartmentId,
        d.name AS department, reviewer.name AS reviewedByName
      FROM store_requests sr JOIN users u ON u.id = sr.requester_id
      LEFT JOIN departments d ON d.id = sr.department_id
      LEFT JOIN users reviewer ON reviewer.id = sr.reviewed_by
      WHERE sr.id = ?`,
    itemsSql: `
      SELECT i.name AS Item, i.sku AS SKU, sri.quantity AS 'Requested',
        sri.issued_quantity AS Issued, i.unit AS Unit
      FROM store_request_items sri JOIN items i ON i.id = sri.item_id
      WHERE sri.store_request_id = ? ORDER BY i.name`,
    auditSql: `
      SELECT a.action AS Action, COALESCE(u.name, 'System') AS Actor,
        a.created_at AS 'Timestamp', a.previous_status AS 'Previous status',
        a.new_status AS 'New status'
      FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.entity_type = 'store_request' AND a.entity_id = ? ORDER BY a.created_at, a.id`
  },
  rfq: {
    roles: ['admin', 'procurement', 'committee'],
    label: 'Request for Quotation',
    requisitionColumn: 'requisition',
    sql: `
      SELECT f.id, f.reference, f.status, f.due_date AS dueDate,
        f.instructions, f.terms, f.message AS invitationMessage,
        f.issued_at AS issuedAt, f.closed_at AS closedAt, f.created_at AS createdAt,
        r.id AS requisitionId, r.title, d.name AS department,
        r.reference AS requisition, ${REQUISITION_DISPLAY_SQL}, u.name AS createdBy,
        supplier.name AS awardedSupplier
      FROM rfqs f JOIN requisitions r ON r.id = f.requisition_id
      JOIN users u ON u.id = f.created_by
      LEFT JOIN departments d ON d.id = r.department_id
      LEFT JOIN quotations q ON q.id = f.selected_quotation_id
      LEFT JOIN suppliers supplier ON supplier.id = q.supplier_id
      WHERE f.id = ?`,
    itemsSql: `
      SELECT item_name AS Item, COALESCE(description, '') AS Description,
        quantity AS Quantity, unit AS Unit
      FROM requisition_items
      WHERE requisition_id = (SELECT requisition_id FROM rfqs WHERE id = ?)
      ORDER BY id`,
    quotationsSql: `
      SELECT q.id AS quotationId, s.name AS Supplier,
        COALESCE(s.contact_name, '') AS Contact, COALESCE(s.email, '') AS Email,
        COALESCE(s.phone, '') AS Phone, COALESCE(q.company, '') AS Company,
        q.amount AS Amount, q.delivery_days AS 'Delivery days',
        q.delivery_date AS 'Delivery date', COALESCE(q.quality_score, 0) AS 'Quality score',
        COALESCE(q.rating_score, 0) AS 'Rating score', COALESCE(q.notes, '') AS Notes,
        q.submitted_at AS Submitted,
        IF(f.selected_quotation_id = q.id, 'Selected supplier', 'Submitted') AS Status
      FROM quotations q
      JOIN suppliers s ON s.id = q.supplier_id
      JOIN rfqs f ON f.id = q.rfq_id
      WHERE q.rfq_id = ?
      ORDER BY q.amount, q.delivery_days, s.name`,
    quotationItemsSql: `
      SELECT qi.quotation_id AS quotationId, s.name AS Supplier,
        qi.item_name AS Item, COALESCE(qi.description, '') AS Description,
        qi.quantity AS Quantity, qi.unit AS Unit, qi.unit_price AS 'Unit price',
        qi.line_total AS 'Line total', COALESCE(qi.comment, '') AS Comment
      FROM quotation_items qi
      JOIN quotations q ON q.id = qi.quotation_id
      JOIN suppliers s ON s.id = q.supplier_id
      WHERE q.rfq_id = ?
      ORDER BY q.amount, q.delivery_days, s.name, qi.id`,
    auditSql: `
      SELECT a.action AS Action, COALESCE(u.name, 'System') AS Actor,
        a.created_at AS 'Timestamp', a.previous_status AS 'Previous status',
        a.new_status AS 'New status'
      FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.entity_type = 'rfq' AND a.entity_id = ? ORDER BY a.created_at, a.id`
  },
  rfqQuotation: {
    roles: ['admin', 'procurement', 'committee'],
    label: 'RFQ Quotation',
    requisitionColumn: 'requisition',
    sql: `
      SELECT q.id, CONCAT(s.name, ' / ', f.reference) AS reference,
        s.name AS supplier, s.contact_name AS supplierContact,
        s.email AS supplierEmail, s.phone AS supplierPhone,
        f.reference AS rfq, f.status AS rfqStatus, f.due_date AS dueDate,
        f.instructions, f.terms, f.message AS invitationMessage,
        r.id AS requisitionId, r.title, d.name AS department,
        r.reference AS requisition, ${REQUISITION_DISPLAY_SQL},
        q.amount, q.delivery_days AS deliveryDays, q.delivery_date AS deliveryDate,
        q.validity_days AS validityDays, q.company AS company,
        q.quality_score AS qualityScore, q.rating_score AS ratingScore,
        q.notes, q.submitted_at AS submittedAt,
        IF(q.submitted_at IS NULL, 'Pending', 'Submitted') AS status
      FROM quotations q
      JOIN suppliers s ON s.id = q.supplier_id
      JOIN rfqs f ON f.id = q.rfq_id
      JOIN requisitions r ON r.id = f.requisition_id
      LEFT JOIN departments d ON d.id = r.department_id
      WHERE q.id = ?`,
    itemsSql: `
      SELECT item_name AS Item, COALESCE(description, '') AS Description,
        quantity AS Quantity, unit AS Unit, unit_price AS 'Unit price',
        line_total AS 'Line total', COALESCE(comment, '') AS Comment
      FROM quotation_items
      WHERE quotation_id = ?
      ORDER BY id`
  },
  purchaseOrder: {
    roles: ['admin', 'procurement'],
    label: 'Purchase Order',
    requisitionColumn: 'requisition',
    sql: `
      SELECT p.id, p.reference, p.type, p.status, p.delivery_date AS deliveryDate,
        p.supplier_contact AS supplierContact, p.supplier_address AS supplierAddress,
        COALESCE(creator.signature, p.prepared_signature) AS preparedSignature,
        p.approved_signature AS approvedSignature,
        p.approved_at AS approvedAt, p.created_at AS createdAt,
        p.subtotal, p.vat_rate AS vatRate, p.vat_amount AS vatAmount,
        p.total, p.amount_in_words AS amountInWords,
        s.name AS supplier, s.contact_name AS contactName, s.phone AS supplierPhone,
        s.email AS supplierEmail, s.address AS registeredAddress,
        r.reference AS requisition, r.id AS requisitionId, ${REQUISITION_DISPLAY_SQL},
        f.reference AS rfq, f.id AS rfqId,
        creator.name AS preparedBy, creator.name AS createdBy,
        COALESCE(reviewer.name, (SELECT ar.recipient_name FROM purchase_order_approval_requests ar
          WHERE ar.purchase_order_id = p.id AND ar.status = 'Approved' ORDER BY ar.id DESC LIMIT 1)) AS approvedBy
      FROM purchase_orders p JOIN suppliers s ON s.id = p.supplier_id
      JOIN rfqs f ON f.id = p.rfq_id JOIN requisitions r ON r.id = f.requisition_id
      JOIN users creator ON creator.id = p.created_by
      LEFT JOIN users reviewer ON reviewer.id = p.reviewed_by
      WHERE p.id = ?`,
    itemsSql: `
      SELECT poi.item_name AS Item, COALESCE(poi.description, '') AS Description,
        poi.quantity AS Quantity, poi.unit AS Unit,
        poi.unit_price AS 'Unit price', poi.line_total AS 'Line total'
      FROM purchase_order_items poi WHERE poi.purchase_order_id = ? ORDER BY poi.id`,
    auditSql: `
      SELECT a.action AS Action, COALESCE(u.name, 'System') AS Actor,
        a.created_at AS 'Timestamp', a.previous_status AS 'Previous status',
        a.new_status AS 'New status'
      FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.entity_type = 'purchase_order' AND a.entity_id = ? ORDER BY a.created_at, a.id`
  },
  supplierPricingResponse: {
    roles: ['admin', 'procurement', 'committee', 'finance'],
    label: 'Supplier Pricing Response',
    sql: `
      SELECT res.id, CONCAT(res.supplier_name, ' · ', po.reference) AS reference,
        res.status, res.supplier_name AS supplier, res.supplier_email AS supplierEmail,
        res.subtotal, res.vat_rate AS vatRate, res.vat_amount AS vatAmount,
        res.other_charges AS otherCharges, res.total,
        res.quotation_validity AS validity, res.delivery_lead_time AS leadTime,
        res.comments, res.technical_remarks AS technicalRemarks,
        res.submitted_at AS submittedAt, res.awarded,
        req.reference AS pricingRequest, req.po_reference AS purchaseOrder,
        s.name AS registeredSupplierName, s.email AS registeredSupplierEmail
      FROM purchase_order_pricing_responses res
      JOIN purchase_order_pricing_requests req ON req.id = res.request_id
      JOIN purchase_orders po ON po.id = res.purchase_order_id
      JOIN suppliers s ON s.id = res.supplier_id
      WHERE res.id = ?`,
    itemsSql: `
      SELECT pri.item_no AS 'Item no', COALESCE(pri.description, pri.item_name) AS Description,
        pri.quantity AS Quantity, pri.unit AS Unit,
        pri.unit_price AS 'Unit price', pri.line_total AS 'Line total'
      FROM purchase_order_pricing_response_items pri
      WHERE pri.response_id = ? ORDER BY pri.item_no, pri.id`,
    auditSql: `
      SELECT a.action AS Action, COALESCE(u.name, 'System') AS Actor,
        a.created_at AS 'Timestamp', a.previous_status AS 'Previous status',
        a.new_status AS 'New status'
      FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.entity_type = 'supplier_pricing_response' AND a.entity_id = ? ORDER BY a.created_at, a.id`
  },
  supplierQuoteComparison: {
    roles: ['admin', 'procurement', 'committee', 'finance'],
    label: 'Supplier Quotation Comparison',
    requisitionColumn: 'requisition',
    sql: `
      SELECT req.id AS requestId, req.reference, po.reference AS purchaseOrder,
        f.reference AS rfq, r.id AS requisitionId, r.reference AS requisition,
        ${REQUISITION_DISPLAY_SQL},
        req.submission_deadline AS deadline, req.currency, req.status,
        req.awarded_at AS awardedAt, req.award_comment AS awardComment
      FROM purchase_order_pricing_requests req
      LEFT JOIN purchase_orders po ON po.id = req.purchase_order_id
      LEFT JOIN rfqs f ON f.id = req.rfq_id
      LEFT JOIN requisitions r ON r.id = req.requisition_id
      WHERE req.id = ?`,
    itemsSql: `
      SELECT res.supplier_name AS Supplier, res.supplier_email AS 'Supplier email',
        pri.item_no AS 'Item no', COALESCE(pri.description, pri.item_name) AS Description,
        pri.quantity AS Quantity, pri.unit AS Unit,
        pri.unit_price AS 'Unit price', pri.line_total AS 'Line total',
        res.total AS 'Quoted total', res.delivery_lead_time AS 'Delivery lead time',
        res.quotation_validity AS Validity, res.comments AS Remarks
      FROM purchase_order_pricing_responses res
      JOIN purchase_order_pricing_response_items pri ON pri.response_id = res.id
      WHERE res.request_id = ? AND res.status = 'Submitted'
      ORDER BY res.id, pri.item_no, pri.id`,
    auditSql: `
      SELECT a.action AS Action, COALESCE(u.name, 'System') AS Actor,
        a.created_at AS 'Timestamp', a.previous_status AS 'Previous status',
        a.new_status AS 'New status'
      FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.entity_type = 'purchase_order_pricing_request' AND a.entity_id = ? ORDER BY a.created_at, a.id`
  },
  goodsReceipt: {
    roles: ['admin', 'procurement', 'storekeeper'],
    label: 'Goods Received Note',
    sql: `
      SELECT g.id, g.reference, g.source, g.expected_at AS expectedAt,
        g.received_at AS receivedAt, u.name AS receivedBy,
        g.supplied_by AS suppliedBy, g.receiving_department AS receivingDepartment,
        g.received_by_name AS receivedByName, g.verified_by_name AS verifiedByName,
        g.received_signature AS receivedSignature, g.verified_signature AS verifiedSignature,
        g.grn_date AS grnDate, g.supervisor_signed_at AS verifiedAt,
        g.procurement_signed_at AS receivedAt, p.reference AS purchaseOrder
      FROM goods_receipts g JOIN users u ON u.id = g.received_by
      LEFT JOIN purchase_orders p ON p.id = g.purchase_order_id
      WHERE g.id = ?`,
    itemsSql: `
      SELECT gi.quantity AS Quantity, i.unit AS Unit,
        i.name AS 'Description item received', gi.comment AS Comment
      FROM goods_receipt_items gi JOIN items i ON i.id = gi.item_id
      WHERE gi.goods_receipt_id = ? ORDER BY gi.id`,
    auditSql: `
      SELECT a.action AS Action, COALESCE(u.name, 'System') AS Actor,
        a.created_at AS 'Timestamp', a.previous_status AS 'Previous status',
        a.new_status AS 'New status'
      FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.entity_type = 'goods_receipt' AND a.entity_id = ? ORDER BY a.created_at, a.id`
  },
  invoice: {
    roles: ['admin', 'finance', 'procurement'],
    label: 'Invoice',
    sql: `
      SELECT i.id, i.reference, i.amount, i.status, i.invoice_date AS invoiceDate,
        i.due_date AS dueDate, i.submitted_at AS submittedAt,
        i.approved_at AS approvedAt, i.paid_at AS paidAt,
        p.reference AS purchaseOrder, s.name AS supplier,
        submitter.name AS submittedBy, reviewer.name AS reviewedBy
      FROM invoices i JOIN purchase_orders p ON p.id = i.purchase_order_id
      JOIN suppliers s ON s.id = p.supplier_id
      JOIN users submitter ON submitter.id = i.submitted_by
      LEFT JOIN users reviewer ON reviewer.id = i.reviewed_by
      WHERE i.id = ?`,
    itemsSql: `
      SELECT p.reference AS 'Purchase order', s.name AS Supplier,
        i.amount AS Amount, i.status AS Status
      FROM invoices i JOIN purchase_orders p ON p.id = i.purchase_order_id
      JOIN suppliers s ON s.id = p.supplier_id WHERE i.id = ?`,
    auditSql: `
      SELECT a.action AS Action, COALESCE(u.name, 'System') AS Actor,
        a.created_at AS 'Timestamp', a.previous_status AS 'Previous status',
        a.new_status AS 'New status'
      FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.entity_type = 'invoice' AND a.entity_id = ? ORDER BY a.created_at, a.id`
  }
};

function recordMeta(row, definition) {
  const labelMap = {
    reference: 'Reference', title: 'Title', status: 'Status', requester: 'Requester',
    requestType: 'Request type',
    department: 'Department', supervisorName: 'Supervisor', forwardedByName: 'Forwarded by',
    submittedAt: 'Submitted', forwardedAt: 'Forwarded', requiredBy: 'Required by',
    supervisorDecision: 'Supervisor decision', supervisorDecisionAt: 'Supervisor decision date',
    approvedAt: 'Approved', approvedBy: 'Approved by', issuedAt: 'Issued',
    paidAt: 'Paid', dueDate: 'Due date', deliveryDate: 'Delivery date',
    deliveryDays: 'Delivery days', validityDays: 'Validity days',
    qualityScore: 'Quality score', ratingScore: 'Rating score', rfqStatus: 'RFQ status',
    receivedAt: 'Received', expectedAt: 'Expected', receivedBy: 'Received by',
    createdAt: 'Created', createdBy: 'Created by', supplier: 'Supplier',
    contactName: 'Contact', supplierEmail: 'Supplier email',
    purchaseOrder: 'Purchase order', requisition: 'Requisition', rfq: 'RFQ',
    invoiceDate: 'Invoice date', amount: 'Amount', total: 'Total',
    justification: 'Justification', budgetCode: 'Budget code', priority: 'Priority',
    purpose: 'Purpose', source: 'Source', awardedSupplier: 'Awarded supplier',
    location: 'Location', remarks: 'Remarks', type: 'Type',
    supplierContact: 'Supplier contact', supplierPhone: 'Supplier phone',
    supplierAddress: 'Supplier address',
    registeredAddress: 'Registered address', subtotal: 'Subtotal',
    vatRate: 'VAT rate', vatAmount: 'VAT amount', amountInWords: 'Amount in words',
    preparedBy: 'Prepared by', requisitionId: 'Requisition ID', rfqId: 'RFQ ID',
    requestId: 'Pricing request ID', pricingRequest: 'Pricing request',
    purchaseOrderReference: 'Purchase order reference', registeredSupplierName: 'Registered supplier name',
    registeredSupplierEmail: 'Registered supplier email', validity: 'Quotation validity',
    leadTime: 'Delivery lead time', technicalRemarks: 'Technical remarks',
    submittedAt: 'Submitted', awarded: 'Awarded', deadline: 'Submission deadline',
    invitationMessage: 'Invitation message', instructions: 'Instructions', terms: 'Terms',
    currency: 'Currency', awardComment: 'Award comment',
    originalRequest: 'Original request', recipient: 'Recipient',
    paymentPurpose: 'Purpose', paidBy: 'Paid by', confirmedAt: 'Payment confirmed on', deliveryDate: 'Delivery date', company: 'Company',
    hodDecision: 'HOD decision', hodDecisionAt: 'HOD decision date', hodReviewer: 'HOD reviewer',
    hodComments: 'HOD comments', financeDecision: 'Finance decision', financeReviewer: 'Finance reviewer',
    financeComments: 'Finance comments', paymentMethod: 'Payment method', bankName: 'Bank name',
    bankTransferNumber: 'Bank transfer number', amountPaid: 'Amount paid', paidBy: 'Paid by', completedAt: 'Completed'

  };
  return Object.entries(row)
    .filter(([key, value]) => !['id', 'requesterId', 'requesterDepartmentId', 'supervisorDepartmentId',
      'assignedToId', 'hodId', 'requisitionId', 'originalDocumentRef',
      'preparedSignature', 'approvedSignature', 'receivedSignature', 'verifiedSignature'].includes(key))
    .filter(([, value]) => value !== null && value !== undefined && value !== '')
    .map(([key, value]) => ({ label: labelMap[key] || key.replace(/([A-Z])/g, ' $1'), value: displayValue(value) }));
}

export async function fetchRecord(type, id, user) {
  const definition = RECORD_QUERIES[type];
  if (!definition) {
    const error = new Error('Unknown record type.');
    error.status = 404;
    throw error;
  }
  const identity = withPortalIdentity(user);
  const roles = assignedRoles(user);
  if (!identity || !definition.roles.some((role) => roles.has(role))) {
    const error = new Error('You do not have permission to export this record.');
    error.status = 403;
    throw error;
  }
  let [[row]] = await pool.query(definition.sql, [id]);
  if (!row) {
    const error = new Error('Record not found.');
    error.status = 404;
    throw error;
  }
  if (type === 'requisition' && !roles.has('admin')) {
    // A Supervisor now creates their own requests, so their own record is always
    // in scope in addition to their Department's records.
    let allowed = ['requestor', 'supervisor'].some((role) => roles.has(role))
      && Number(row.requesterId) === Number(user.id);
    if (roles.has('supervisor')) {
      const allowedDepartment = row.supervisorDepartmentId ?? row.requesterDepartmentId;
      allowed ||= Number(user.departmentId) === Number(allowedDepartment);
    }
    if (!allowed) {
      const error = new Error('This request is outside your assigned role scope.');
      error.status = 403;
      throw error;
    }
  }
  if (type === 'paymentRequest' && !roles.has('admin') && !roles.has('finance')
    && Number(row.hodId) !== Number(user.id)) {
    const error = new Error('This payment request is outside your assigned role scope.');
    error.status = 403;
    throw error;
  }
  if (type === 'pettyCashInstruction' && !roles.has('admin') && !roles.has('finance')
    && Number(row.assignedToId) !== Number(user.id)) {
    const error = new Error('This payment record is outside your assigned role scope.');
    error.status = 403;
    throw error;
  }
  if (definition.requisitionColumn) {
    const requisition = row.requisitionId
      ? requisitionDisplayReference(row) : row[definition.requisitionColumn];
    const {
      displaySubmittedAt, displayCreatedAt, displayDepartment,
      displayDepartmentSequence, ...visibleRow
    } = row;
    row = { ...visibleRow, [definition.requisitionColumn]: requisition };
  }
  if (definition.requisitionDisplay) {
    // Show the HHR/<department>/<MM>/<YY>/<0001> number instead of the stored
    // PR-... reference, and keep the helper columns out of the summary.
    const { displaySubmittedAt, displayCreatedAt, displayDepartment, displayDepartmentSequence, ...rest } = row;
    const originalRequest = row.requisitionId ? requisitionDisplayReference(row) : row.originalDocumentRef;
    row = { reference: rest.reference, originalRequest, ...rest, confirmedAt: localDateTime(row.confirmedAt) };
  }
  const itemsQuery = definition.itemsSql ? definition.itemsSql : null;
  const paymentsQuery = definition.paymentsSql || null;
  const quotationsQuery = definition.quotationsSql || null;
  const quotationItemsQuery = definition.quotationItemsSql || null;
  const historyQuery = definition.activitySql || definition.auditSql;
  const [items] = itemsQuery ? await pool.query(itemsQuery, [id]) : [[]];
  const [payments] = paymentsQuery ? await pool.query(paymentsQuery, [id]) : [[]];
  const [quotationRows] = quotationsQuery ? await pool.query(quotationsQuery, [id]) : [[]];
  const [quotationItems] = quotationItemsQuery ? await pool.query(quotationItemsQuery, [id]) : [[]];
  const [activity] = historyQuery ? await pool.query(historyQuery, [id]) : [[]];
  const quotations = quotationRows.map((quotation) => ({
    ...quotation,
    items: quotationItems.filter((item) => Number(item.quotationId) === Number(quotation.quotationId))
  }));
  return {
    type,
    label: definition.label,
    reference: row.reference || String(id),
    displayReference: type === 'requisition'
      ? requisitionDisplayReference(row)
      : row.originalRequest || row.reference || String(id),
    row,
    meta: recordMeta(row, definition),
    items,
    quotations,
    quotationItems,
    payments,
    activity,
    notes: row.supervisorNotes || row.justification || row.purpose || ''
  };
}

function paintDocumentPage(doc) {
  const inset = 24;
  doc.save().rect(0, 0, doc.page.width, doc.page.height).fill(THEME.page).restore();
  doc.save()
    .rect(inset, inset, doc.page.width - inset * 2, doc.page.height - inset * 2)
    .fill(THEME.card)
    .restore();
  return inset;
}

function recordFooter(doc, record = null) {
  const pages = doc.bufferedPageRange();
  const generated = `Generated ${new Date().toISOString().replace('T', ' ').slice(0, 16)} UTC`;
  for (let index = pages.start; index < pages.start + pages.count; index += 1) {
    doc.switchToPage(index);
    const footerY = doc.page.height - doc.page.margins.bottom - (record?.type === 'purchaseOrder' ? 34 : 12);
    if (record?.type === 'purchaseOrder') {
      doc.font('Helvetica-Bold').fontSize(8).fillColor(THEME.navy)
        .text(BRAND.organization, 40, footerY, { width: 260, lineBreak: false });
      doc.font('Helvetica').fontSize(7).fillColor(THEME.muted)
        .text('Procurement & Stores — official document', 40, footerY + 11, { width: 260, lineBreak: false });
      doc.text(`Ref: ${documentValue(record.reference)}`, 40, footerY - 5,
        { width: doc.page.width - 80, align: 'right', lineBreak: false });
      doc.text(`Status: ${documentValue(record.row.status)}`, 40, footerY + 4,
        { width: doc.page.width - 80, align: 'right', lineBreak: false });
      doc.text(`Page ${index - pages.start + 1} of ${pages.count}`, 40, footerY + 13,
        { width: doc.page.width - 80, align: 'right', lineBreak: false });
    } else {
      doc.font('Helvetica').fontSize(8).fillColor(THEME.muted)
        .text(generated, 40, footerY, { width: 260, lineBreak: false });
      doc.text(`Page ${index - pages.start + 1} of ${pages.count}`, 40, footerY, {
        width: doc.page.width - 80, align: 'right', lineBreak: false
      });
    }
  }
}

// Date and time as the people using the system see it (DISPLAY_TIMEZONE), e.g. 12/12/2026 16:25.
function localDateTime(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: process.env.DISPLAY_TIMEZONE || 'Africa/Kigali',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(date).reduce((result, part) => ({ ...result, [part.type]: part.value }), {});
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute}`;
}

function documentValue(value) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return displayValue(value);
  const text = String(value).trim();
  return text === '—' ? '' : text;
}

function documentDate(value) {
  const text = documentValue(value);
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(text);
  return match ? match[1] : text;
}

function moneyText(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '0.00';
  return number.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function officialHeader(doc, record, title) {
  const inset = paintDocumentPage(doc);
  const margin = 40;
  const bandHeight = 70;
  doc.save()
    .rect(inset, inset, doc.page.width - inset * 2, bandHeight)
    .fill(THEME.teal)
    .restore();

  const logo = logoPath();
  if (logo) {
    try {
      doc.image(logo, margin, 32, { width: 48, height: 48, fit: [48, 48], contain: true });
    } catch { /* Branding is optional if the asset cannot be read. */ }
  }
  const textX = logo ? margin + 58 : margin;
  doc.font('Helvetica-Bold').fontSize(14).fillColor(THEME.card)
    .text(BRAND.organization, textX, 39, { width: 260, lineBreak: false, ellipsis: true });
  doc.font('Helvetica').fontSize(8).fillColor('#D8DFDF')
    .text(BRAND.caption, textX, 61, { width: 260, lineBreak: false, ellipsis: true });

  doc.font('Helvetica-Bold').fontSize(16).fillColor(THEME.navy)
    .text(title, margin, 106, { width: doc.page.width - 80, align: 'center', lineBreak: false });
  const meta = [
    `Reference: ${documentValue(record.displayReference || record.reference)}`,
    `Status: ${documentValue(record.row.status)}`,
    `Date: ${documentDate(record.row.submittedAt || record.row.createdAt)}`
  ].filter((part) => !part.endsWith(': '));
  doc.font('Helvetica').fontSize(8).fillColor(THEME.muted)
    .text(meta.join('  |  '), margin, 132, {
      width: doc.page.width - 80, align: 'center', lineBreak: false, ellipsis: true
    });
  doc.moveTo(margin, 150).lineTo(doc.page.width - margin, 150).strokeColor(THEME.rule).stroke();
  return 166;
}

function officialPageStart(record, title) {
  return (doc) => officialHeader(doc, record, title);
}

function ensureSpace(doc, y, height, pageStart) {
  if (y + height <= doc.page.height - 56) return y;
  doc.addPage();
  return pageStart(doc);
}

function drawOfficialField(doc, label, value, x, y, width) {
  doc.font('Helvetica-Bold').fontSize(9).fillColor(THEME.navy)
    .text(label, x, y, { width, lineBreak: false });
  doc.font('Helvetica').fontSize(9).fillColor(THEME.navy)
    .text(documentValue(value), x, y + 14, { width, lineBreak: false, ellipsis: true });
}

async function signatureBuffer(value) {
  if (typeof value !== 'string') return null;
  const dataUrl = value.trim().match(/^data:image\/([a-z0-9.+-]+);base64,([\s\S]+)$/i);
  const base64 = dataUrl ? dataUrl[2] : value.trim();
  if (!base64 || !/^[A-Za-z0-9+/=\s]+$/.test(base64)) return null;
  let buffer;
  try {
    buffer = Buffer.from(base64, 'base64');
  } catch { return null; }
  if (!buffer.length) return null;
  const mime = dataUrl ? dataUrl[1].toLowerCase() : '';
  if (mime === 'image/png' || mime === 'image/jpeg') return buffer;
  // Browser signature pads commonly arrive as WebP, which PDFKit cannot embed.
  // Normalising unsupported formats to PNG keeps the uploaded image visible.
  try {
    return await sharp(buffer).png().toBuffer();
  } catch { return null; }
}

async function drawSignatureField(doc, label, value, signature, x, y, width, date = '') {
  const panelHeight = 92;
  doc.save().rect(x - 8, y - 8, width, panelHeight).fill(THEME.stripe).restore();
  doc.save().rect(x - 8, y - 8, 3, panelHeight).fill(THEME.teal).restore();
  doc.font('Helvetica-Bold').fontSize(9).fillColor(THEME.navy)
    .text(label, x, y, { width: width - 16, lineBreak: false });
  const image = await signatureBuffer(signature);
  if (image) {
    try {
      doc.image(image, x, y + 14, { fit: [width - 24, 52], align: 'left', valign: 'bottom' });
    } catch { /* a corrupt cached signature must not block the document */ }
  }
  doc.moveTo(x, y + 70).lineTo(x + width - 16, y + 70).strokeColor(THEME.rule).stroke();
  doc.font('Helvetica').fontSize(8).fillColor(THEME.navy)
    .text(documentValue(value), x, y + 74, { width: width - 16, lineBreak: false, ellipsis: true });
  if (date) {
    doc.font('Helvetica').fontSize(7).fillColor(THEME.navy)
      .text(documentValue(date), x, y + 84, { width: width - 16, lineBreak: false, ellipsis: true });
  }
}

async function drawGoodsReceiptSignatureField(doc, label, name, signature, signedAt, x, y, width) {
  const panelHeight = 92;
  doc.save().rect(x - 8, y - 8, width, panelHeight).fill(THEME.stripe).restore();
  doc.save().rect(x - 8, y - 8, 3, panelHeight).fill(THEME.teal).restore();
  doc.font('Helvetica-Bold').fontSize(9).fillColor(THEME.navy)
    .text(label, x, y, { width: width - 16, lineBreak: false });
  doc.font('Helvetica-Bold').fontSize(8).fillColor(THEME.navy)
    .text(documentValue(name) || 'Name not recorded', x, y + 12, {
      width: width - 16, lineBreak: false, ellipsis: true
    });
  const image = await signatureBuffer(signature);
  if (image) {
    try {
      doc.image(image, x, y + 25, { fit: [width - 24, 42], align: 'left', valign: 'bottom' });
    } catch { /* a corrupt cached signature must not block the document */ }
  }
  doc.moveTo(x, y + 70).lineTo(x + width - 16, y + 70).strokeColor(THEME.rule).stroke();
  doc.font('Helvetica').fontSize(7).fillColor(THEME.navy)
    .text(signedAt ? `Signed: ${documentDate(signedAt)}` : 'Date not recorded', x, y + 76, {
      width: width - 16, lineBreak: false, ellipsis: true
    });
}

function drawOfficialTable(doc, { columns, rows, y, emptyRows = 0, pageStart, rowHeight = 22 }) {
  const margin = 40;
  const width = doc.page.width - 80;
  const weightTotal = columns.reduce((sum, column) => sum + column.weight, 0);
  const widths = columns.map((column) => width * column.weight / weightTotal);
  let currentY = y;

  function drawHeader() {
    doc.save().rect(margin, currentY, width, 22).fill(THEME.stripeStrong).restore();
    let x = margin;
    columns.forEach((column, index) => {
      doc.font('Helvetica-Bold').fontSize(8).fillColor(THEME.navy)
        .text(column.label, x + 5, currentY + 7, {
          width: widths[index] - 10, align: column.align || 'left', lineBreak: false, ellipsis: true
        });
      x += widths[index];
    });
    currentY += 22;
  }

  function drawRow(values, shaded) {
    if (shaded) doc.save().rect(margin, currentY, width, rowHeight).fill(THEME.stripe).restore();
    let x = margin;
    columns.forEach((column, index) => {
      doc.font('Helvetica').fontSize(8).fillColor(THEME.navy)
        .text(documentValue(values[column.key]), x + 5, currentY + 6, {
          width: widths[index] - 10, align: column.align || 'left', lineBreak: false, ellipsis: true
        });
      x += widths[index];
    });
    doc.moveTo(margin, currentY + rowHeight).lineTo(margin + width, currentY + rowHeight)
      .strokeColor(THEME.rule).stroke();
    currentY += rowHeight;
  }

  drawHeader();
  [...rows, ...Array.from({ length: emptyRows }, () => ({}))].forEach((values, index) => {
    if (currentY + rowHeight > doc.page.height - 56) {
      doc.addPage();
      currentY = pageStart(doc);
      drawHeader();
    }
    drawRow(values, index % 2 === 1);
  });
  return currentY + 12;
}

async function drawRequisitionDocument(doc, record) {
  const row = record.row;
  const pageStart = officialPageStart(record, 'MATERIAL REQUEST FORM');
  let y = pageStart(doc);
  const columnWidth = (doc.page.width - 100) / 2;
  const secondColumnX = 40 + columnWidth + 20;

  drawOfficialField(doc, 'Requesting Department:', row.department || row.supervisorDepartment, 40, y, columnWidth);
  drawOfficialField(doc, 'Location where the items are needed:', row.location, secondColumnX, y, columnWidth);
  y += 40;
  drawOfficialField(doc, 'Request Type:', row.requestType || 'Not selected', 40, y, columnWidth);
  y += 36;

  const money = (value) => {
    const n = Number(value);
    if (!Number.isFinite(n)) return '';
    return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  };
  const itemRows = record.items.map((item, index) => ({
    number: String(index + 1),
    quantity: documentValue(item.Quantity),
    unit: documentValue(item.Unit) || 'unit',
    description: [documentValue(item.Item), documentValue(item.Description)].filter(Boolean).join(' - '),
    unitPrice: money(item['Unit price']),
    lineTotal: money(item['Line total'])
  }));
  y = drawOfficialTable(doc, {
    columns: [
      { key: 'number', label: 'Item No.', weight: 0.7, align: 'center' },
      { key: 'quantity', label: 'Qty', weight: 0.6, align: 'center' },
      { key: 'unit', label: 'Unit', weight: 0.7, align: 'center' },
      { key: 'description', label: 'Description', weight: 3.0 },
      { key: 'unitPrice', label: 'Unit price (RWF)', weight: 1.1, align: 'right' },
      { key: 'lineTotal', label: 'Total (RWF)', weight: 1.1, align: 'right' }
    ],
    rows: itemRows,
    emptyRows: 0,
    y,
    pageStart
  });

  const totalsX = 40 + (doc.page.width - 80) * 0.58;
  const totalsW = (doc.page.width - 80) * 0.42;
  const totals = [
    ['Subtotal', money(row.subtotal)],
    [`VAT (${Number(row.vatRate || 0)}%)`, money(row.vatAmount)],
    ['Grand total', money(row.total)]
  ];
  y = ensureSpace(doc, y, 18 + totals.length * 18 + 24, pageStart);
  totals.forEach(([label, value], idx) => {
    const rowY = y + idx * 18;
    const bold = label === 'Grand total';
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).fillColor(THEME.navy)
      .text(label + ':', totalsX, rowY, { width: totalsW * 0.55, align: 'right' });
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).fillColor(THEME.navy)
      .text(value || '0.00', totalsX + totalsW * 0.55, rowY, { width: totalsW * 0.45 - 6, align: 'right' });
  });
  y += totals.length * 18 + 6;
  if (documentValue(row.amountInWords)) {
    y = ensureSpace(doc, y, 24, pageStart);
    doc.font('Helvetica-Bold').fontSize(9).fillColor(THEME.navy).text('Amount in words:', 40, y, { continued: false });
    doc.font('Helvetica').fontSize(9).fillColor(THEME.navy).text(documentValue(row.amountInWords), 125, y, { width: doc.page.width - 165 });
    y = Math.max(y + 14, doc.y) + 8;
  }

  y = ensureSpace(doc, y, 70, pageStart);
  await drawSignatureField(doc, 'Prepared By:', row.preparedBy, row.preparedSignature, 40, y, columnWidth);
  // The Approved by block appears once the Head of Department (or Committee
  // member) has approved the order with their signature.
  if (row.approvedSignature) {
    await drawSignatureField(doc, 'Approved By:', row.approvedBy, row.approvedSignature, secondColumnX, y, columnWidth);
  }
}

function grnPhone(value) {
  const parts = documentValue(value).split('·').map((part) => part.trim()).filter(Boolean);
  return parts.find((part) => /^[+\d][\d\s()-]{6,}$/.test(part)) || '';
}

function grnSupplierLines(value) {
  const parts = documentValue(value).split('·').map((part) => part.trim()).filter(Boolean);
  if (!parts.length) return '';
  const phone = grnPhone(value);
  const email = parts.find((part) => part.includes('@'));
  const name = parts[0];
  const contact = parts.slice(1).find((part) =>
    part !== phone && part !== email && !part.includes('@') && !/^[+\d][\d\s()-]{6,}$/.test(part));
  const address = parts.filter((part) => ![name, contact, phone, email].includes(part)).join(', ');
  return [name, [contact, phone].filter(Boolean).join(' · '), email, address]
    .filter(Boolean).join('\n');
}

function drawWrappedField(doc, label, value, x, y, width, minHeight = 36) {
  doc.font('Helvetica-Bold').fontSize(9).fillColor(THEME.navy)
    .text(label, x, y, { width, lineBreak: false });
  const valueY = y + 13;
  const text = documentValue(value);
  if (text) {
    doc.font('Helvetica').fontSize(9).fillColor(THEME.navy)
      .text(text, x, valueY, { width });
  }
  const used = text ? Math.max(0, doc.y - valueY) : 0;
  return Math.max(minHeight, 13 + used + 8);
}

function drawGoodsReceiptTable(doc, rows, y, pageStart) {
  const margin = 40;
  const width = doc.page.width - 80;
  const columns = [
    { key: 'quantity', label: 'Quantity', weight: 0.8, align: 'center' },
    { key: 'unit', label: 'Unit', weight: 0.8, align: 'center' },
    { key: 'description', label: 'Description item received', weight: 2.6 },
    { key: 'comment', label: 'Comment', weight: 1.8 }
  ];
  const totalWeight = columns.reduce((sum, column) => sum + column.weight, 0);
  const widths = columns.map((column) => width * column.weight / totalWeight);

  function drawHeader(currentY) {
    doc.save().rect(margin, currentY, width, 24).fill(THEME.stripeStrong).restore();
    let x = margin;
    columns.forEach((column, index) => {
      doc.font('Helvetica-Bold').fontSize(8).fillColor(THEME.navy)
        .text(column.label, x + 5, currentY + 7, {
          width: widths[index] - 10, align: column.align || 'left', lineBreak: false, ellipsis: true
        });
      x += widths[index];
    });
    return currentY + 24;
  }

  let currentY = drawHeader(y);
  rows.forEach((values, index) => {
    doc.font('Helvetica').fontSize(9);
    const heights = columns.map((column, columnIndex) =>
      doc.heightOfString(documentValue(values[column.key]) || '—', { width: widths[columnIndex] - 10 }));
    const rowHeight = Math.max(26, ...heights.map((height) => height + 12));
    if (currentY + rowHeight > doc.page.height - 56) {
      doc.addPage();
      currentY = drawHeader(pageStart(doc));
    }
    if (index % 2 === 1) doc.save().rect(margin, currentY, width, rowHeight).fill(THEME.stripe).restore();
    let x = margin;
    columns.forEach((column, columnIndex) => {
      doc.font('Helvetica').fontSize(9).fillColor(THEME.navy)
        .text(documentValue(values[column.key]) || '—', x + 5, currentY + 6, {
          width: widths[columnIndex] - 10, align: column.align || 'left', lineBreak: true
        });
      x += widths[columnIndex];
    });
    doc.moveTo(margin, currentY + rowHeight).lineTo(margin + width, currentY + rowHeight)
      .strokeColor(THEME.rule).stroke();
    currentY += rowHeight;
  });
  return currentY + 12;
}

async function drawGoodsReceiptDocument(doc, record) {
  const row = record.row;
  const pageStart = officialPageStart(record, 'GOOD RECEIVED NOTE');
  const startY = pageStart(doc);
  const usable = doc.page.width - 80;
  const leftWidth = usable * 0.34;
  const rightWidth = usable - leftWidth - 20;
  const secondColumnX = 40 + leftWidth + 20;

  const leftHeight = drawWrappedField(
    doc, 'Receiving Department:', row.receivingDepartment, 40, startY, leftWidth
  );
  const rightHeight = drawWrappedField(
    doc, 'Supplied by:', grnSupplierLines(row.suppliedBy), secondColumnX, startY, rightWidth
  );
  const detailY = startY + Math.max(leftHeight, rightHeight) + 6;
  drawWrappedField(doc, 'Tel. No.:', grnPhone(row.suppliedBy), 40, detailY, leftWidth, 24);
  drawWrappedField(doc, 'Date:', documentDate(row.grnDate), secondColumnX, detailY, rightWidth, 24);
  let y = detailY + 32;

  doc.moveTo(40, y - 8).lineTo(doc.page.width - 40, y - 8).strokeColor(THEME.rule).stroke();

  const itemRows = record.items.map((item) => ({
    quantity: documentValue(item.Quantity),
    unit: documentValue(item.Unit) || 'unit',
    description: documentValue(item['Description item received']),
    comment: documentValue(item.Comment)
  }));
  y = drawGoodsReceiptTable(doc, itemRows, y, pageStart);

  y = ensureSpace(doc, y, 120, pageStart);
  const signatureWidth = (doc.page.width - 100) / 2;
  const signatureX = 40 + signatureWidth + 20;
  await drawGoodsReceiptSignatureField(
    doc, 'RECEIVED BY', row.receivedByName, row.receivedSignature, row.receivedAt, 40, y, signatureWidth
  );
  await drawGoodsReceiptSignatureField(
    doc, 'VERIFIED BY', row.verifiedByName, row.verifiedSignature, row.verifiedAt, signatureX, y, signatureWidth
  );
}

async function drawGenericRecordDocument(doc, record) {
  const title = String(record.label || 'BUSINESS DOCUMENT').toUpperCase();
  const pageStart = officialPageStart(record, title);
  const margin = 40;
  const columnWidth = (doc.page.width - 100) / 2;
  const secondColumnX = margin + columnWidth + 20;
  let y = pageStart(doc);

  const meta = record.meta || [];
  for (let index = 0; index < meta.length; index += 2) {
    y = ensureSpace(doc, y, 34, pageStart);
    const left = meta[index];
    const right = meta[index + 1];
    drawOfficialField(doc, left.label, left.value, margin, y, columnWidth);
    if (right) drawOfficialField(doc, right.label, right.value, secondColumnX, y, columnWidth);
    y += 34;
  }
  y += 8;

  if (record.notes) {
    y = ensureSpace(doc, y, 60, pageStart);
    doc.font('Helvetica-Bold').fontSize(9).fillColor(THEME.navy)
      .text('PURPOSE / NOTES', margin, y, { width: doc.page.width - 80 });
    y += 14;
    doc.font('Helvetica').fontSize(9).fillColor(THEME.navy)
      .text(record.notes, margin, y, { width: doc.page.width - 80 });
    y = Math.max(doc.y + 12, y + 28);
  }

  function columnsFor(rows) {
    const keys = Object.keys(rows[0] || {});
    return keys.map((key) => {
      const label = key.replace(/([A-Z])/g, ' $1').replace(/^./, (character) => character.toUpperCase());
      const longest = Math.max(label.length,
        ...rows.slice(0, 12).map((row) => documentValue(row[key]).length));
      const numeric = rows.slice(0, 12).every((row) => {
        const value = documentValue(row[key]);
        return value === '' || !Number.isNaN(Number(value));
      });
      return {
        key,
        label,
        weight: Math.min(3.5, Math.max(0.6, longest / 12)),
        align: numeric ? 'right' : 'left'
      };
    });
  }

  function table(sectionTitle, rows) {
    if (!rows || !rows.length) return;
    y = ensureSpace(doc, y, 60, pageStart);
    doc.font('Helvetica-Bold').fontSize(9).fillColor(THEME.navy)
      .text(sectionTitle.toUpperCase(), margin, y, { width: doc.page.width - 80 });
    y += 14;
    y = drawOfficialTable(doc, { columns: columnsFor(rows), rows, y, pageStart });
    y += 4;
  }

  table('Items and details', record.items);
  table('Payments', record.payments);
  table('Activity and approval history', record.activity);
}

function drawRfqDocument(doc, record) {
  const pageStart = officialPageStart(record, 'REQUEST FOR QUOTATION');
  const margin = 40;
  const columnWidth = (doc.page.width - 100) / 2;
  const secondColumnX = margin + columnWidth + 20;
  let y = pageStart(doc);

  function section(title) {
    y = ensureSpace(doc, y, 34, pageStart);
    doc.font('Helvetica-Bold').fontSize(9).fillColor(THEME.navy)
      .text(title.toUpperCase(), margin, y, { width: doc.page.width - 80 });
    y += 16;
  }

  function fields(entries) {
    for (let index = 0; index < entries.length; index += 2) {
      y = ensureSpace(doc, y, 38, pageStart);
      const leftHeight = drawWrappedField(doc, entries[index].label, entries[index].value,
        margin, y, columnWidth, 30);
      const right = entries[index + 1];
      const rightHeight = right
        ? drawWrappedField(doc, right.label, right.value, secondColumnX, y, columnWidth, 30) : 0;
      y += Math.max(leftHeight, rightHeight) + 3;
    }
  }

  const mainFields = record.meta.filter((field) => field.label !== 'Invitation message');
  fields(mainFields);

  if (documentValue(record.row.invitationMessage)) {
    section('Invitation sent to suppliers');
    y = drawWrappedField(doc, 'Message from Procurement', record.row.invitationMessage,
      margin, y, doc.page.width - 80, 36) + y + 6;
  }

  section('Items included in the invitation');
  if (record.items.length) {
    y = drawOfficialTable(doc, {
      columns: [
        { key: 'Item', label: 'Item', weight: 2 },
        { key: 'Quantity', label: 'Quantity', weight: 0.8, align: 'right' },
        { key: 'Unit', label: 'Unit', weight: 0.8 }
      ],
      rows: record.items,
      y,
      pageStart
    });
    for (const item of record.items) {
      if (!documentValue(item.Description)) continue;
      y = ensureSpace(doc, y, 42, pageStart);
      y = drawWrappedField(doc, 'Requested item details',
        `${documentValue(item.Item)}: ${documentValue(item.Description)}`,
        margin, y, doc.page.width - 80, 30) + y + 4;
    }
  } else {
    y = drawWrappedField(doc, 'Items', 'No requested item details were found.',
      margin, y, doc.page.width - 80, 30) + y + 4;
  }

  section(`Supplier responses (${record.quotations.length})`);
  if (!record.quotations.length) {
    y = drawWrappedField(doc, 'Responses', 'No supplier responses have been received.',
      margin, y, doc.page.width - 80, 30) + y + 4;
    return;
  }

  for (const quote of record.quotations) {
    y = ensureSpace(doc, y, 38, pageStart);
    doc.font('Helvetica-Bold').fontSize(9).fillColor(THEME.navy)
      .text(`SUPPLIER QUOTATION: ${documentValue(quote.Supplier)}`, margin, y, {
        width: doc.page.width - 80, lineBreak: false, ellipsis: true
      });
    y += 18;

    fields([
      { label: 'Supplier', value: quote.Supplier },
      { label: 'Company', value: quote.Company },
      { label: 'Contact', value: quote.Contact },
      { label: 'Email', value: quote.Email },
      { label: 'Phone', value: quote.Phone },
      { label: 'Amount (RWF)', value: moneyText(quote.Amount) },
      { label: 'Delivery days', value: quote['Delivery days'] },
      { label: 'Delivery date', value: documentDate(quote['Delivery date']) },
      { label: 'Quality score', value: `${quote['Quality score']}/5` },
      { label: 'Rating score', value: `${quote['Rating score']}/5` },
      { label: 'Submitted', value: localDateTime(quote.Submitted) },
      { label: 'Status', value: quote.Status }
    ]);

    if (documentValue(quote.Notes)) {
      y = ensureSpace(doc, y, 42, pageStart);
      y = drawWrappedField(doc, 'Supplier notes', quote.Notes, margin, y,
        doc.page.width - 80, 30) + y + 6;
    }

    if (quote.items.length) {
      y = ensureSpace(doc, y, 32, pageStart);
      doc.font('Helvetica-Bold').fontSize(8).fillColor(THEME.navy)
        .text('QUOTED ITEMS AND PRICES', margin, y, { width: doc.page.width - 80 });
      y += 14;
      y = drawOfficialTable(doc, {
        columns: [
          { key: 'Item', label: 'Item', weight: 1.8 },
          { key: 'Quantity', label: 'Qty', weight: 0.6, align: 'right' },
          { key: 'Unit', label: 'Unit', weight: 0.6 },
          { key: 'Unit price', label: 'Unit price (RWF)', weight: 1, align: 'right' },
          { key: 'Line total', label: 'Line total (RWF)', weight: 1, align: 'right' }
        ],
        rows: quote.items.map((item) => ({
          ...item,
          'Unit price': moneyText(item['Unit price']),
          'Line total': moneyText(item['Line total'])
        })),
        y,
        pageStart
      });
      for (const item of quote.items) {
        y = ensureSpace(doc, y, 48, pageStart);
        const details = [
          documentValue(item.Description) ? `Description: ${documentValue(item.Description)}` : '',
          `Supplier comment: ${documentValue(item.Comment) || '—'}`
        ].filter(Boolean).join('\n');
        y = drawWrappedField(doc, 'Quoted item details',
          `${documentValue(item.Item)}\n${details}`,
          margin, y, doc.page.width - 80, 36) + y + 4;
      }
    } else {
      y = drawWrappedField(doc, 'Quoted items', 'No itemized prices were submitted.',
        margin, y, doc.page.width - 80, 30) + y + 4;
    }
  }
}

function drawRfqQuotationDocument(doc, record) {
  const row = record.row;
  const pageStart = officialPageStart(record, 'RFQ QUOTATION');
  const margin = 40;
  const columnWidth = (doc.page.width - 100) / 2;
  const secondColumnX = margin + columnWidth + 20;
  let y = pageStart(doc);

  function section(title) {
    y = ensureSpace(doc, y, 34, pageStart);
    doc.font('Helvetica-Bold').fontSize(9).fillColor(THEME.navy)
      .text(title.toUpperCase(), margin, y, { width: doc.page.width - 80 });
    y += 16;
  }

  function fields(entries) {
    const visible = entries.filter((entry) => documentValue(entry.value) !== '');
    for (let index = 0; index < visible.length; index += 2) {
      y = ensureSpace(doc, y, 38, pageStart);
      const leftHeight = drawWrappedField(doc, visible[index].label, visible[index].value,
        margin, y, columnWidth, 30);
      const right = visible[index + 1];
      const rightHeight = right
        ? drawWrappedField(doc, right.label, right.value, secondColumnX, y, columnWidth, 30) : 0;
      y += Math.max(leftHeight, rightHeight) + 3;
    }
  }

  fields([
    { label: 'Supplier', value: row.supplier },
    { label: 'Company', value: row.company },
    { label: 'Supplier contact', value: row.supplierContact },
    { label: 'Supplier email', value: row.supplierEmail },
    { label: 'Supplier phone', value: row.supplierPhone },
    { label: 'RFQ reference', value: row.rfq },
    { label: 'Requisition', value: row.requisition },
    { label: 'Request title', value: row.title },
    { label: 'Department', value: row.department },
    { label: 'RFQ status', value: row.rfqStatus },
    { label: 'Response deadline', value: documentDate(row.dueDate) },
    { label: 'Quoted amount (RWF)', value: moneyText(row.amount) },
    { label: 'Delivery days', value: row.deliveryDays },
    { label: 'Delivery date', value: documentDate(row.deliveryDate) },
    { label: 'Validity days', value: row.validityDays },
    { label: 'Submitted', value: localDateTime(row.submittedAt) },
    { label: 'Quotation status', value: row.status }
  ]);

  const invitationDetails = [
    ['Invitation message', row.invitationMessage],
    ['Instructions', row.instructions],
    ['Terms', row.terms]
  ].filter(([, value]) => documentValue(value));
  if (invitationDetails.length) {
    section('RFQ invitation details');
    for (const [label, value] of invitationDetails) {
      y = ensureSpace(doc, y, 42, pageStart);
      y = drawWrappedField(doc, label, value, margin, y, doc.page.width - 80, 30) + y + 5;
    }
  }

  section('Itemized prices');
  if (record.items.length) {
    y = drawOfficialTable(doc, {
      columns: [
        { key: 'Item', label: 'Item', weight: 2 },
        { key: 'Quantity', label: 'Qty', weight: 0.7, align: 'right' },
        { key: 'Unit', label: 'Unit', weight: 0.8 },
        { key: 'Unit price', label: 'Unit price (RWF)', weight: 1.2, align: 'right' },
        { key: 'Line total', label: 'Line total (RWF)', weight: 1.2, align: 'right' }
      ],
      rows: record.items.map((item) => ({
        ...item,
        'Unit price': moneyText(item['Unit price']),
        'Line total': moneyText(item['Line total'])
      })),
      y,
      pageStart
    });
  } else {
    y = drawWrappedField(doc, 'Itemized prices', 'No itemized prices were submitted.',
      margin, y, doc.page.width - 80, 30) + y + 4;
  }

  if (documentValue(row.notes)) {
    section('Supplier notes');
    y = drawWrappedField(doc, 'Notes', row.notes, margin, y,
      doc.page.width - 80, 36) + y + 4;
  }
}

function purchaseOrderDate(value) {
  const text = documentValue(value);
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : text;
}

function purchaseOrderPageStart(record) {
  return (doc) => {
    const inset = paintDocumentPage(doc);
    const margin = 40;
    const width = doc.page.width - margin * 2;
    const bandY = inset + 22;
    const bandHeight = 62;
    const row = record.row;
    doc.save().rect(margin, bandY, width, bandHeight).fill(THEME.teal).restore();

    const logo = logoPath();
    if (logo) {
      try {
        doc.image(logo, margin + 14, bandY + 10, { width: 42, height: 42, fit: [42, 42], contain: true });
      } catch { /* Branding is optional if the asset cannot be read. */ }
    }
    const textX = margin + (logo ? 66 : 14);
    doc.font('Helvetica-Bold').fontSize(13).fillColor(THEME.card)
      .text(BRAND.organization.toUpperCase(), textX, bandY + 17, { width: 220, lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(8).fillColor('#D8DFDF')
      .text(BRAND.caption, textX, bandY + 36, { width: 220, lineBreak: false });

    const approvedAt = purchaseOrderDate(row.approvedAt || row.createdAt);
    doc.font('Helvetica').fontSize(7).fillColor(THEME.card)
      .text(documentValue(record.reference), margin + width - 150, bandY + 13, { width: 138, align: 'right', lineBreak: false });
    doc.text(documentValue(row.status), margin + width - 150, bandY + 25, { width: 138, align: 'right', lineBreak: false });
    doc.text(approvedAt, margin + width - 150, bandY + 37, { width: 138, align: 'right', lineBreak: false });

    doc.font('Helvetica-Bold').fontSize(15).fillColor(THEME.navy)
      .text('PURCHASE ORDER', margin, bandY + 76, { width, align: 'center', lineBreak: false });
    const ruleY = bandY + 101;
    doc.moveTo(margin, ruleY).lineTo(doc.page.width - margin, ruleY).strokeColor('#CFE5C8').stroke();
    return ruleY + 14;
  };
}

function drawPurchaseOrderTable(doc, rows, y, pageStart) {
  const margin = 40;
  const width = doc.page.width - margin * 2;
  const columns = [
    { key: 'number', label: 'Item No.', weight: 0.65, align: 'center' },
    { key: 'quantity', label: 'Quantity', weight: 0.85, align: 'center' },
    { key: 'unit', label: 'Unit', weight: 0.7 },
    { key: 'description', label: 'Description', weight: 3.8 },
    { key: 'amount', label: 'Amount', weight: 1.15, align: 'right' }
  ];
  const weightTotal = columns.reduce((sum, column) => sum + column.weight, 0);
  const widths = columns.map((column) => width * column.weight / weightTotal);
  let currentY = y;

  function drawHeader() {
    doc.save().rect(margin, currentY, width, 24).fill(THEME.stripeStrong).restore();
    let x = margin;
    columns.forEach((column, index) => {
      doc.font('Helvetica-Bold').fontSize(8).fillColor(THEME.navy)
        .text(column.label, x + 5, currentY + 7, {
          width: widths[index] - 10, align: column.align || 'left', lineBreak: false, ellipsis: true
        });
      x += widths[index];
    });
    doc.save().rect(margin, currentY, width, 24).strokeColor('#CFE5C8').lineWidth(0.5).stroke().restore();
    let verticalX = margin;
    widths.slice(0, -1).forEach((columnWidth) => {
        verticalX += columnWidth;
        doc.moveTo(verticalX, currentY).lineTo(verticalX, currentY + 24).strokeColor('#CFE5C8').lineWidth(0.5).stroke();
    });
    currentY += 24;
  }

  drawHeader();
  rows.forEach((row, rowIndex) => {
    doc.font('Helvetica').fontSize(8);
    const descriptionWidth = widths[3] - 10;
    const nameHeight = doc.heightOfString(row.itemName || ' ', { width: descriptionWidth });
    const detailHeight = row.description ? doc.heightOfString(row.description, { width: descriptionWidth }) : 0;
    const descriptionHeight = nameHeight + (detailHeight ? detailHeight + 2 : 0);
    const rowHeight = Math.max(22, descriptionHeight + 10);
    if (currentY + rowHeight > doc.page.height - 110) {
      doc.addPage();
      currentY = pageStart(doc);
      drawHeader();
    }
    if (rowIndex % 2 === 1) doc.save().rect(margin, currentY, width, rowHeight).fill(THEME.stripe).restore();
    let x = margin;
    columns.forEach((column, index) => {
      if (index === 3) {
        doc.font('Helvetica-Bold').fontSize(8).fillColor(THEME.navy)
          .text(documentValue(row.itemName), x + 5, currentY + 5, { width: widths[index] - 10 });
        if (row.description) {
          doc.font('Helvetica').fontSize(7).fillColor(THEME.muted)
            .text(documentValue(row.description), x + 5, currentY + 5 + nameHeight + 1,
              { width: widths[index] - 10 });
        }
      } else {
        doc.font('Helvetica').fontSize(8).fillColor(THEME.navy)
          .text(documentValue(row[column.key]), x + 5, currentY + 5, {
            width: widths[index] - 10,
            align: column.align || 'left',
            lineBreak: false,
            ellipsis: true
          });
      }
      x += widths[index];
    });
    doc.save().rect(margin, currentY, width, rowHeight).strokeColor('#CFE5C8').lineWidth(0.5).stroke().restore();
    let verticalX = margin;
    widths.slice(0, -1).forEach((columnWidth) => {
      verticalX += columnWidth;
      doc.moveTo(verticalX, currentY).lineTo(verticalX, currentY + rowHeight).strokeColor('#CFE5C8').lineWidth(0.5).stroke();
    });
    currentY += rowHeight;
  });
  return currentY + 8;
}

function drawPurchaseOrderField(doc, label, value, x, y, width) {
  const labelWidth = 94;
  const valueX = x + labelWidth;
  const valueWidth = width - labelWidth;
  const text = documentValue(value) || '—';
  doc.font('Helvetica-Bold').fontSize(8).fillColor(THEME.navy)
    .text(label, x, y, { width: labelWidth - 4 });
  doc.font('Helvetica').fontSize(8).fillColor(THEME.navy)
    .text(text, valueX, y, { width: valueWidth });
  const height = doc.heightOfString(text, { width: valueWidth });
  return Math.max(14, height + 2);
}

async function drawPurchaseOrderDocument(doc, record) {
  const row = record.row;
  const pageStart = purchaseOrderPageStart(record);
  const margin = 40;
  const columnWidth = (doc.page.width - margin * 2 - 20) / 2;
  const secondColumnX = margin + columnWidth + 20;
  let y = pageStart(doc);
  const fieldRows = [
    [['Supplier:', row.supplier], ['P.O No:', record.reference]],
    [['Supplier Contact:', row.supplierContact], ['Type:', row.type || 'Standard']],
    [['Address:', row.supplierAddress], ['Date:', purchaseOrderDate(row.createdAt)]],
    [['Date of Delivery:', purchaseOrderDate(row.deliveryDate)], null]
  ];
  for (const [left, right] of fieldRows) {
    const leftHeight = drawPurchaseOrderField(doc, left[0], left[1], margin, y, columnWidth);
    const rightHeight = right
      ? drawPurchaseOrderField(doc, right[0], right[1], secondColumnX, y, columnWidth)
      : leftHeight;
    y += Math.max(leftHeight, rightHeight) + 7;
  }

  y += 4;
  doc.save().rect(margin, y, doc.page.width - margin * 2, 34).fill(THEME.stripe).restore();
  doc.font('Helvetica-Bold').fontSize(9).fillColor(THEME.navy)
    .text('Gentlemen:', margin + 8, y + 6, { width: doc.page.width - margin * 2 - 16, lineBreak: false });
  doc.font('Helvetica').fontSize(8).fillColor(THEME.navy)
    .text('Please furnish this office the following articles subject to the terms and conditions contained herein:',
      margin + 8, y + 19, { width: doc.page.width - margin * 2 - 16, lineBreak: false, ellipsis: true });
  y += 42;

  const items = (record.items || []).map((item, index) => ({
    number: String(index + 1),
    quantity: documentValue(item.Quantity),
    unit: documentValue(item.Unit) || 'unit',
    itemName: documentValue(item.Item),
    description: documentValue(item.Description),
    amount: moneyText(item['Line total'])
  }));
  y = drawPurchaseOrderTable(doc, items.length ? items : [{
    number: '', quantity: '', unit: '', itemName: '', description: '', amount: ''
  }], y, pageStart);

  const totalsX = margin + (doc.page.width - margin * 2) * 0.55;
  const totalsWidth = doc.page.width - margin - totalsX;
  if (row.subtotal !== null && row.subtotal !== undefined) {
    doc.save().rect(totalsX, y, totalsWidth, 20).fill(THEME.stripe).restore();
    doc.font('Helvetica').fontSize(8).fillColor(THEME.navy)
      .text('Subtotal', totalsX + 6, y + 6, { width: totalsWidth * 0.5 });
    doc.text(moneyText(row.subtotal), totalsX + totalsWidth * 0.5, y + 6,
      { width: totalsWidth - 10, align: 'right' });
    y += 20;
  }
  doc.save().rect(totalsX, y, totalsWidth, 20).fill(THEME.stripe).restore();
  doc.font('Helvetica-Bold').fontSize(8).fillColor(THEME.navy)
    .text('Total', totalsX + 6, y + 6, { width: totalsWidth * 0.5 });
  doc.text(moneyText(row.total), totalsX + totalsWidth * 0.5, y + 6,
    { width: totalsWidth - 10, align: 'right' });
  y += 28;

  doc.save().rect(margin, y, doc.page.width - margin * 2, 22).fill(THEME.stripe).restore();
  doc.font('Helvetica').fontSize(7).fillColor(THEME.navy)
    .text('In case of failure to make the full delivery within the time specified and specification above.',
      margin + 6, y + 7, { width: doc.page.width - margin * 2 - 12, lineBreak: false, ellipsis: true });
  y += 34;
  y = ensureSpace(doc, y, 110, pageStart);
  doc.font('Helvetica-Bold').fontSize(9).fillColor(THEME.navy)
    .text('Sincerely Yours,', margin, y, { width: doc.page.width - margin * 2 });
  y += 18;
  const approved = Boolean(row.approvedAt)
    || ['Approved', 'Partially received', 'Received', 'Completed'].includes(row.status);
  if (approved && row.approvedSignature) {
    await drawSignatureField(
      doc, 'Approved By:', row.approvedBy, row.approvedSignature, margin, y, columnWidth,
      purchaseOrderDate(row.approvedAt)
    );
  } else if (!approved) {
    await drawSignatureField(
      doc, 'Prepared By:', row.preparedBy, row.preparedSignature, margin, y, columnWidth
    );
  }
}

export async function renderRecordPdf(record) {
  const doc = new PDFDocument({
    size: 'A4', margin: 40, compress: false, bufferPages: true,
    info: { Title: `${record.label} ${record.reference}`, Author: BRAND.organization }
  });
  const chunks = [];
  doc.on('data', (chunk) => chunks.push(chunk));
  const done = new Promise((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  if (record.type === 'requisition') await drawRequisitionDocument(doc, record);
  else if (record.type === 'rfq') drawRfqDocument(doc, record);
  else if (record.type === 'rfqQuotation') drawRfqQuotationDocument(doc, record);
  else if (record.type === 'purchaseOrder') await drawPurchaseOrderDocument(doc, record);
  else if (record.type === 'goodsReceipt') await drawGoodsReceiptDocument(doc, record);
  else await drawGenericRecordDocument(doc, record);
  recordFooter(doc, record);
  doc.end();
  return done;
}

// Complete procurement review: every workflow document is rendered in order in
// one PDF, matching the on-screen and printed sequence. Missing stages are
// printed as explicit notices instead of being silently skipped.
export async function renderProcurementReviewPdf(review) {
  const doc = new PDFDocument({
    size: 'A4', margin: 40, compress: false, bufferPages: true,
    info: { Title: `Procurement review ${review?.root?.requestReference || ''}`.trim(), Author: BRAND.organization }
  });
  const chunks = [];
  doc.on('data', (chunk) => chunks.push(chunk));
  const done = new Promise((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  let first = true;
  for (const stage of review?.stages || []) {
    for (const entry of stage.documents || []) {
      if (!first) doc.addPage();
      first = false;
      const official = entry.official;
      if (!entry.available || !official) {
        const missingRecord = {
          label: entry.title || 'WORKFLOW DOCUMENT',
          reference: review?.root?.requestReference || '',
          row: { status: entry.status || 'Not available' }
        };
        const pageStart = officialPageStart(missingRecord, 'WORKFLOW DOCUMENT NOT AVAILABLE');
        const margin = 40;
        let y = pageStart(doc);
        doc.font('Helvetica-Bold').fontSize(10).fillColor(THEME.navy)
          .text((entry.title || 'Workflow document').toUpperCase(), margin, y, { width: doc.page.width - 80 });
        y += 20;
        doc.font('Helvetica').fontSize(9).fillColor(THEME.navy)
          .text(`Stage: ${stage.title}`, margin, y, { width: doc.page.width - 80 });
        y += 18;
        doc.font('Helvetica').fontSize(9).fillColor(THEME.navy)
          .text(entry.message || 'This workflow document has not been generated or uploaded yet.',
            margin, y, { width: doc.page.width - 80 });
        continue;
      }
      await drawGenericRecordDocument(doc, {
        type: 'review',
        label: official.title,
        reference: official.reference,
        displayReference: official.reference,
        row: { status: official.status, createdAt: official.date, submittedAt: official.date },
        meta: [
          { label: 'Workflow stage', value: stage.title },
          { label: 'Document status', value: entry.status || official.status || '' },
          ...(official.meta || [])
        ],
        notes: official.notes,
        items: official.rows,
        activity: []
      });
    }
  }
  if (first) {
    const pageStart = officialPageStart({ reference: review?.root?.requestReference || '', row: {} }, 'PROCUREMENT REVIEW');
    let y = pageStart(doc);
    doc.font('Helvetica').fontSize(10).fillColor(THEME.navy)
      .text('No procurement workflow documents are available for this record.', 40, y, { width: doc.page.width - 80 });
  }
  recordFooter(doc);
  doc.end();
  return done;
}

export async function renderRecordXlsx(record) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = BRAND.organization;
  workbook.title = `${record.label} ${record.reference}`;
  const summary = workbook.addWorksheet('Summary');
  summary.getCell('A1').value = BRAND.organization;
  summary.getCell('A1').font = { bold: true, size: 15 };
  summary.getCell('A2').value = BRAND.title;
  summary.getCell('A3').value = `${record.label}: ${record.reference}`;
  summary.getCell('A3').font = { bold: true, size: 12 };
  let rowNumber = 5;
  for (const entry of record.meta) {
    summary.getCell(rowNumber, 1).value = entry.label;
    summary.getCell(rowNumber, 1).font = { bold: true };
    summary.getCell(rowNumber, 2).value = entry.value;
    rowNumber += 1;
  }
  summary.getColumn(1).width = 28;
  summary.getColumn(2).width = 70;

  function addSheet(name, rows) {
    if (!rows.length) return;
    const sheet = workbook.addWorksheet(safeSheetName(name));
    const columns = Object.keys(rows[0]);
    sheet.addRow(columns).font = { bold: true, color: { argb: XLSX_INK } };
    sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XLSX_HEADER_FILL } };
    rows.forEach((data) => sheet.addRow(columns.map((column) => displayValue(data[column]))));
    columns.forEach((column, index) => {
      sheet.getColumn(index + 1).width = Math.min(45, Math.max(16, column.length + 4));
    });
    sheet.headerFooter.oddFooter = '&CPage &P of &N';
  }
  addSheet('Items', record.items);
  if (record.type === 'rfq') {
    addSheet('Supplier responses', record.quotations.map(({ items, ...quotation }) => quotation));
    addSheet('Quoted item prices', record.quotationItems);
  }
  addSheet('Payments', record.payments);
  addSheet('Activity', record.activity);
  summary.headerFooter.oddFooter = '&CPage &P of &N';
  return workbook.xlsx.writeBuffer();
}

function logoPath() {
  return LOGO_CANDIDATES.find((candidate) => {
    try { return fs.statSync(candidate).isFile(); } catch { return false; }
  }) || null;
}

function safeFilename(value) {
  return String(value).replace(/[^a-z0-9-_]+/gi, '-').replace(/^-|-$/g, '').slice(0, 80) || 'record';
}

// Excel worksheet names cannot contain these characters; report titles such as
// "Damaged / Rejected Goods" must still produce a valid workbook.
function safeSheetName(value) {
  return String(value).replace(/[*?:\\/[\]]+/g, '-').replace(/^-|-$/g, '').slice(0, 31) || 'Report';
}

export function exportFilename(label, format, reference = '') {
  const date = new Date().toISOString().slice(0, 10);
  const subject = safeFilename(reference || label);
  return `${subject}-${date}.${format}`;
}

const PORTAL_EXPORT_KEY = 'portalRequisitions';
const PORTAL_EXPORT_FIELDS = {
  submitted: 'COALESCE(r.submitted_at, r.created_at)',
  created: 'r.created_at',
  approved: 'r.supervisor_decision_at',
  forwarded: 'r.forwarded_at',
  required: 'r.required_by'
};
const PORTAL_SORTABLE = {
  reference: 'r.reference', title: 'r.title', requester: 'u.name',
  department: 'COALESCE(d.name, \'\')', status: 'r.status',
  submitted: 'COALESCE(r.submitted_at, r.created_at)', approved: 'r.supervisor_decision_at'
};

const APPROVED_EXPORT_STATUSES = [REQUISITION_STATUS.APPROVED, REQUISITION_STATUS.FORWARDED];
const EXPORT_STATUS_ALIASES = {
  draft: REQUISITION_STATUS.DRAFT,
  submitted: REQUISITION_STATUS.SUBMITTED,
  pending: REQUISITION_STATUS.PENDING,
  'pending approval': REQUISITION_STATUS.PENDING,
  information: REQUISITION_STATUS.INFORMATION,
  'information required': REQUISITION_STATUS.INFORMATION,
  approved: REQUISITION_STATUS.APPROVED,
  rejected: REQUISITION_STATUS.REJECTED,
  forwarded: REQUISITION_STATUS.FORWARDED,
  review: REQUISITION_STATUS.UNDER_REVIEW,
  'under procurement review': REQUISITION_STATUS.UNDER_REVIEW,
  completed: REQUISITION_STATUS.COMPLETED,
  cancelled: REQUISITION_STATUS.CANCELLED
};

function normalizeExportStatuses(value) {
  const raw = String(value || '').trim().slice(0, 200);
  if (!raw) return [];
  const values = raw.split(',').flatMap((part) => {
    const status = part.trim();
    if (!status) return [];
    const lower = status.toLowerCase();
    if (['approved', 'approved group', 'approved-group', 'approved forwarded', 'approved or forwarded'].includes(lower)) {
      return APPROVED_EXPORT_STATUSES;
    }
    return [hasOwn(EXPORT_STATUS_ALIASES, lower) ? EXPORT_STATUS_ALIASES[lower] : status];
  });
  return [...new Set(values.filter(Boolean))];
}

async function reportFormatting() {
  try {
    const settings = await getSettings();
    return {
      currency: settings.default_currency || 'USD',
      currencySymbol: settings.currency_symbol || '',
      precision: Number.isInteger(Number(settings.decimal_precision))
        ? Number(settings.decimal_precision) : 2,
      timezone: settings.timezone || 'UTC',
      dateFormat: settings.date_format || 'DD/MM/YYYY',
      timeFormat: settings.time_format || '24'
    };
  } catch {
    return {
      currency: 'USD', currencySymbol: '', precision: 2,
      timezone: 'UTC', dateFormat: 'DD/MM/YYYY', timeFormat: '24'
    };
  }
}

function isMoneyColumn(column) {
  return /cost|total|amount|price|balance/i.test(String(column || ''));
}

function isNumericValue(value) {
  return typeof value === 'number' || /^-?\d+(\.\d+)?$/.test(String(value ?? ''));
}

const EXPORT_DATE_VALUE = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?(?:\s*UTC)?$/;

function isDateValue(value) {
  return typeof value === 'string' && EXPORT_DATE_VALUE.test(value.trim());
}

function parseReportDate(value) {
  if (value instanceof Date) return value;
  const match = EXPORT_DATE_VALUE.exec(String(value || '').trim());
  if (!match) return new Date(value);
  return new Date(`${match[1]}T${match[2]}:${match[3] || '00'}Z`);
}

function formatReportDateTime(value, report = {}) {
  const date = parseReportDate(value);
  if (Number.isNaN(date.getTime())) return '—';
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: report.timezone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short'
    }).formatToParts(date).reduce((result, part) => ({ ...result, [part.type]: part.value }), {});
  } catch {
    parts = { year: '', month: '', day: '', hour: '', minute: '', timeZoneName: 'UTC' };
  }
  const { year, month, day } = parts;
  const dateText = report.dateFormat === 'MM/DD/YYYY' ? `${month}/${day}/${year}`
    : report.dateFormat === 'YYYY-MM-DD' ? `${year}-${month}-${day}`
      : `${day}/${month}/${year}`;
  let timeText = `${parts.hour}:${parts.minute}`;
  if (report.timeFormat === '12') {
    const hour = Number(parts.hour);
    timeText = `${hour % 12 || 12}:${parts.minute} ${hour >= 12 ? 'PM' : 'AM'}`;
  }
  return `${dateText} ${timeText}${parts.timeZoneName ? ` ${parts.timeZoneName}` : ''}`;
}

function exportFormatValue(value, column, report = {}) {
  if (value instanceof Date || isDateValue(value)) return formatReportDateTime(value, report);
  if (isMoneyColumn(column) && isNumericValue(value)) {
    const precision = Number.isInteger(report.precision) ? report.precision : 2;
    try {
      return new Intl.NumberFormat('en-US', {
        style: 'currency', currency: report.currency || 'USD',
        minimumFractionDigits: precision, maximumFractionDigits: precision
      }).format(Number(value));
    } catch {
      return new Intl.NumberFormat('en-US', {
        style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2
      }).format(Number(value));
    }
  }
  return displayValue(value);
}

function xlsxCellValue(value, column) {
  if (isMoneyColumn(column) && isNumericValue(value)) return Number(value);
  if (isDateValue(value)) return parseReportDate(value);
  return value == null ? '—' : value;
}

function xlsxNumberFormat(column, report = {}) {
  const precision = Number.isInteger(report.precision) ? report.precision : 2;
  const digits = precision > 0 ? `.${'0'.repeat(precision)}` : '';
  if (isMoneyColumn(column)) {
    const symbol = report.currencySymbol || { USD: '$', EUR: '€', GBP: '£' }[report.currency];
    return symbol ? `"${symbol}"#,##0${digits}` : `#,##0${digits} "${report.currency || 'USD'}"`;
  }
  return undefined;
}

// Portal reports are never global: Requesters receive only their own rows and
// Supervisors only rows from their assigned Department. The same predicates
// used by the list screens are applied here so downloads match what is visible.
export async function fetchPortalRequisitions(query, user) {
  const identity = withPortalIdentity(user);
  const roles = assignedRoles(user);
  if (!identity || !['requestor', 'supervisor'].some((role) => roles.has(role))) {
    const error = new Error('You do not have permission to export this report.');
    error.status = 403;
    throw error;
  }

  const where = [];
  const params = [];
  const scopes = [];
  if (roles.has('requestor')) {
    scopes.push('r.requester_id = ?');
    params.push(user.id);
  }
  if (roles.has('supervisor')) {
    const [[account]] = await pool.execute('SELECT department_id FROM users WHERE id = ?', [user.id]);
    if (!account?.department_id) {
      const error = new Error('Your account is not assigned to a Department.');
      error.status = 403;
      throw error;
    }
    scopes.push('(r.department_id = ? OR r.requester_id = ?)');
    params.push(account.department_id, user.id);
  }
  where.push(`(${scopes.join(' OR ')})`);

  const requesterId = Number(query.requesterId);
  if (Number.isInteger(requesterId) && requesterId > 0) {
    where.push('r.requester_id = ?');
    params.push(requesterId);
  }
  const rawStatus = String(query.status || '').trim().slice(0, 200);
  const statuses = normalizeExportStatuses(rawStatus);
  if (statuses.length === 1) {
    where.push('r.status = ?');
    params.push(statuses[0]);
  } else if (statuses.length > 1) {
    where.push(`r.status IN (${statuses.map(() => '?').join(',')})`);
    params.push(...statuses);
  }
  if (['1', 'true'].includes(String(query.hasDecision || '').toLowerCase())) {
    where.push('r.supervisor_decision_at IS NOT NULL');
  }
  const search = String(query.search || '').trim().toLowerCase().slice(0, 120);
  if (search) {
    where.push(`(LOWER(r.reference) LIKE ? OR LOWER(r.title) LIKE ? OR LOWER(u.name) LIKE ?
      OR LOWER(COALESCE(r.justification, '')) LIKE ? OR EXISTS (
        SELECT 1 FROM requisition_items si
        WHERE si.requisition_id = r.id
          AND (LOWER(si.item_name) LIKE ? OR LOWER(COALESCE(si.description, '')) LIKE ?
            OR LOWER(COALESCE(si.remarks, '')) LIKE ?)
      ))`);
    const pattern = `%${search}%`;
    params.push(pattern, pattern, pattern, pattern, pattern, pattern, pattern);
  }
  const filter = parseDateFilter(query, PORTAL_EXPORT_FIELDS, { defaultField: 'submitted' });
  if (filter.error) {
    const error = new Error(filter.error);
    error.status = 400;
    throw error;
  }
  const dateClause = dateFilterClause(filter, PORTAL_EXPORT_FIELDS, params);
  if (dateClause) where.push(dateClause.replace(/^ AND \(|\)$/g, ''));

  let sql = `SELECT r.id AS requisitionId, r.reference AS Reference, ${REQUISITION_DISPLAY_SQL},
      r.title AS Title,
      COALESCE(d.name, '—') AS Department, u.name AS Requester,
      COALESCE(su.name, '—') AS Supervisor, r.status AS Status,
      r.priority AS Priority, COALESCE(r.required_by, '—') AS 'Required by',
      COALESCE(r.submitted_at, r.created_at) AS 'Submitted at',
      COALESCE(r.supervisor_decision_at, '—') AS 'Approved at',
      COALESCE(r.forwarded_at, '—') AS 'Forwarded at'
     FROM requisitions r
     JOIN users u ON u.id = r.requester_id
     LEFT JOIN departments d ON d.id = r.department_id
     LEFT JOIN users su ON su.id = r.supervisor_id
     WHERE ${where.join(' AND ')}
     ORDER BY COALESCE(r.submitted_at, r.created_at) DESC, r.id DESC`;
  sql = applySort(sql, { sortable: PORTAL_SORTABLE }, query);
  const [queryRows] = await pool.query(sql, params);
  const rows = formatRequisitionReportRows(queryRows, 'Reference');

  const appliedFilters = [];
  if (Number.isInteger(requesterId) && requesterId > 0) appliedFilters.push(`Requester ID: ${requesterId}`);
  if (statuses.length) appliedFilters.push(`Status: ${statuses.join(', ')}`);
  if (query.search) appliedFilters.push(`Search: ${String(query.search).trim()}`);
  if (PORTAL_SORTABLE[String(query.sort || '').trim()]) {
    appliedFilters.push(`Sort: ${query.sort} ${String(query.direction || '').toLowerCase() === 'asc' ? 'ascending' : 'descending'}`);
  }
  if (filter.active) {
    appliedFilters.push(`${filter.field}: ${query.from || 'beginning'} to ${query.to || 'today'}`);
  }
  return {
    label: roles.has('supervisor') ? 'Department purchase requisitions' : 'My purchase requisitions',
    rows,
    dateField: filter.field,
    from: query.from || '',
    to: query.to || '',
    filters: appliedFilters.join(' · ') || 'None',
    ...await reportFormatting()
  };
}

export function availableExports() {
  const reports = Object.entries(EXPORT_DEFINITIONS).map(([key, definition]) => ({
    key, label: definition.label, role: rolesFor(definition),
    dateFields: Object.keys(definition.dateFields)
  }));
  reports.push({
    key: PORTAL_EXPORT_KEY,
    label: 'My / Department purchase requisitions',
    role: 'requestor or supervisor',
    dateFields: Object.keys(PORTAL_EXPORT_FIELDS)
  });
  return reports;
}

const EXPORT_PERMISSIONS = {
  requisitions: [{ action: 'review', subject: 'ProcurementRequest', scope: 'all' }],
  receivedRequests: [{ action: 'review', subject: 'ProcurementRequest', scope: 'all' }],
  rfqs: [
    { action: 'manage', subject: 'RFQ', scope: 'all' },
    { action: 'review', subject: 'Quotation', scope: 'all' }
  ],
  purchaseOrders: [{ action: 'manage', subject: 'PurchaseOrder', scope: 'all' }],
  goodsReceipts: [{ action: 'manage', subject: 'Inventory', scope: 'all' }],
  invoices: [{ action: 'read', subject: 'Invoice', scope: 'all' }],
  financePayments: [{ action: 'read', subject: 'Payment', scope: 'all' }],
  pettyCashPayments: [{ action: 'read', subject: 'Payment', scope: 'all' }],
  pettyCashPaymentRecords: [{ action: 'read', subject: 'Payment', scope: 'all' }],
  pettyCashLedger: [{ action: 'read', subject: 'Payment', scope: 'all' }],
  pettyCashEmergencyRequests: [{ action: 'read', subject: 'EmergencyPayment', scope: 'all' }],
  storeRequests: [{ action: 'read', subject: 'Inventory', scope: 'all' }],
  inventory: [{ action: 'read', subject: 'Inventory', scope: 'all' }],
  inventoryMovements: [{ action: 'read', subject: 'Inventory', scope: 'all' }],
  suppliers: [{ action: 'read', subject: 'Supplier', scope: 'all' }],
  users: [{ action: 'manage', subject: 'Users', scope: 'all' }],
  auditLogs: [{ action: 'read', subject: 'AuditLog', scope: 'all' }],
  committeeMembers: [{ action: 'manage', subject: 'RFQ', scope: 'all' }],
  supervisorRequesters: [{ action: 'read', subject: 'DepartmentUser', scope: 'all' }],
  supervisorStock: [{ action: 'read', subject: 'Inventory', scope: 'all' }],
  stockkeeperRequesters: [{ action: 'read', subject: 'DepartmentUser', scope: 'all' }],
  stockkeeperItems: [{ action: 'read', subject: 'Inventory', scope: 'all' }],
  stockkeeperTransactions: [{ action: 'read', subject: 'Inventory', scope: 'all' }],
  stockkeeperBinCard: [{ action: 'read', subject: 'Inventory', scope: 'all' }],
  stockkeeperStockIn: [{ action: 'read', subject: 'Inventory', scope: 'all' }],
  stockkeeperStockOut: [{ action: 'read', subject: 'Inventory', scope: 'all' }],
  stockkeeperCurrentBalance: [{ action: 'read', subject: 'Inventory', scope: 'all' }],
  stockkeeperDepartmentStock: [{ action: 'read', subject: 'Inventory', scope: 'all' }],
  stockkeeperStockMovement: [{ action: 'read', subject: 'Inventory', scope: 'all' }],
  stockkeeperLowStock: [{ action: 'read', subject: 'Inventory', scope: 'all' }],
  stockkeeperDamagedGoods: [{ action: 'read', subject: 'Inventory', scope: 'all' }],
  stockkeeperSupplierDeliveries: [{ action: 'read', subject: 'Inventory', scope: 'all' }]
};

export function canExport(user, key) {
  if (!user) return false;
  const identity = withPortalIdentity(user);
  const roles = assignedRoles(user);
  if (key === PORTAL_EXPORT_KEY) {
    return ['requestor', 'supervisor'].some((role) => roles.has(role))
      && hasApiPermission(identity.permissions, [
        { action: 'read', subject: 'Requisition', scope: 'own' },
        { action: 'review', subject: 'Requisition', scope: 'all' }
      ]);
  }
  const definition = EXPORT_DEFINITIONS[key];
  if (!definition) return false;
  const requirements = EXPORT_PERMISSIONS[key];
  if (!requirements || !(roles.has('admin') || rolesFor(definition).some((role) => roles.has(role)))) return false;
  return hasApiPermission(identity.permissions, requirements);
}

async function reportScope(definition, query, user) {
  if (!definition.scope) return { clause: '', params: [] };
  const identity = withPortalIdentity(user);
  if (definition.scope === 'bin-card-item') {
    const itemId = Number(query.itemId);
    if (!Number.isInteger(itemId) || itemId < 1) {
      const error = new Error('Select a valid inventory item before exporting its Bin Card.');
      error.status = 400;
      throw error;
    }
    const subStockIds = await loadStockkeeperSubStockIds(pool, user.id);
    if (!subStockIds.length) return { clause: 'AND 1 = 0', params: [itemId, itemId] };
    const [[item]] = await pool.execute(
      `SELECT sub_stock_id AS subStockId FROM items
        WHERE id = ? AND sub_stock_id IN (${subStockIds.map(() => '?').join(',')})`,
      [itemId, ...subStockIds]
    );
    if (!item) {
      const error = new Error('You are not assigned to this inventory item.');
      error.status = 404;
      throw error;
    }
    return {
      clause: 'AND m.item_id = ? AND m.sub_stock_id = ?',
      params: [itemId, itemId, Number(item.subStockId)]
    };
  }
  if (definition.scope === 'stockkeeper-substocks') {
    const subStockIds = await loadStockkeeperSubStockIds(pool, user.id);
    return subStockIds.length
      ? { clause: `AND i.sub_stock_id IN (${subStockIds.map(() => '?').join(',')})`, params: subStockIds }
      : { clause: 'AND 1 = 0', params: [] };
  }
  if (definition.scope === 'petty-cash-officer') {
    // Officers only report on the instructions assigned to them.
    if (assignedRoles(user).has('admin')) return { clause: '', params: [] };
    return { clause: 'AND i.assigned_to = ?', params: [user.id] };
  }
  if (definition.scope === 'petty-cash-ledger') {
    if (assignedRoles(user).has('admin')) return { clause: '', params: [] };
    return { clause: 'AND (l.instruction_id IS NULL OR i.assigned_to = ?)', params: [user.id] };
  }
  if (definition.scope === 'petty-cash-emergency-requester') {
    return { clause: 'AND pr.requester_id = ?', params: [user.id] };
  }
  if (definition.scope === 'supervisor-stock') {
    const subStockIds = await loadSupervisorSubStockIds(
      pool, user.id, user.departmentId ?? user.department_id
    );
    return subStockIds.length
      ? { clause: `AND i.sub_stock_id IN (${placeholderList(subStockIds)})`, params: subStockIds }
      : { clause: 'AND 1 = 0', params: [] };
  }
  if (!assignedRoles(user).has('supervisor')) return { clause: '', params: [] };
  const [[account]] = await pool.execute('SELECT department_id FROM users WHERE id = ?', [user.id]);
  if (!account?.department_id) {
    const error = new Error('Your account is not assigned to a Department.');
    error.status = 403;
    throw error;
  }
  return {
    clause: 'AND u.department_id = ?',
    params: [account.department_id]
  };
}

function applySort(sql, definition, query) {
  const sort = String(query.sort || '').trim();
  if (!definition.sortable || !hasOwn(definition.sortable, sort)) return sql;
  const direction = String(query.direction || '').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  return sql.replace(/\bORDER\s+BY\b[\s\S]*$/i, `ORDER BY ${definition.sortable[sort]} ${direction}`);
}

function displayValue(value) {
  if (value == null) return '—';
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return '—';
    const iso = value.toISOString();
    return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
  }
  if (typeof value === 'object') return JSON.stringify(value);
  const text = String(value);
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text)) return `${text.slice(0, 10)} ${text.slice(11)} UTC`;
  return text;
}

function textFilterClause(definition, query, params) {
  const clauses = [];
  for (const filter of definition.textFilters || []) {
    const raw = String(query[filter.key] || '').trim().slice(0, 120);
    if (!raw) continue;
    if (filter.unassignedValue === raw && filter.unassignedClause) {
      clauses.push(filter.unassignedClause);
      continue;
    }
    clauses.push(filter.clause);
    const value = filter.exact ? raw : `%${raw}%`;
    const placeholders = (filter.clause.match(/\?/g) || []).length;
    for (let index = 0; index < placeholders; index += 1) params.push(value);
  }
  for (const [param, groups] of Object.entries(definition.groupFilters || {})) {
    const group = String(query[param] || '').trim();
    if (!hasOwn(groups, group)) continue;
    const statuses = groups[group];
    clauses.push(`r.status IN (${statuses.map(() => '?').join(',')})`);
    params.push(...statuses);
  }
  for (const [param, clausesByValue] of Object.entries(definition.customFilters || {})) {
    const value = String(query[param] || '').trim();
    if (!hasOwn(clausesByValue, value)) continue;
    clauses.push(clausesByValue[value]);
  }
  return clauses.length ? ` AND ${clauses.join(' AND ')}` : '';
}

function describeFilters(definition, query, filter) {
  const items = [];
  if (filter.active) {
    items.push(`${filter.field}: ${query.from || 'beginning'} to ${query.to || 'today'}`);
  }
  for (const entry of definition.textFilters || []) {
    const raw = String(query[entry.key] || '').trim();
    if (raw) items.push(`${entry.key}: ${raw}`);
  }
  for (const [param, groups] of Object.entries(definition.groupFilters || {})) {
    const group = String(query[param] || '').trim();
    if (hasOwn(groups, group)) items.push(`${param}: ${group}`);
  }
  for (const [param, values] of Object.entries(definition.customFilters || {})) {
    const value = String(query[param] || '').trim();
    if (hasOwn(values, value)) items.push(`${param}: ${query[param]}`);
  }
  if (definition.scope === 'bin-card-item' && query.itemId) items.push(`Item ID: ${query.itemId}`);
  const sort = String(query.sort || '').trim();
  if (definition.sortable && hasOwn(definition.sortable, sort)) {
    items.push(`Sort: ${sort} ${String(query.direction || '').toLowerCase() === 'asc' ? 'ascending' : 'descending'}`);
  }
  return items.join(' · ') || 'None';
}

function formatRequisitionReportRows(rows, column, displayReference = false) {
  if (!column) return rows;
  return rows.map((row) => {
    const reference = displayReference || row.requisitionId
      ? requisitionDisplayReference(row) : row[column];
    const {
      displaySubmittedAt, displayCreatedAt, displayDepartment,
      displayDepartmentSequence, ...visibleRow
    } = row;
    return { ...visibleRow, [column]: reference };
  });
}

function summaryTotals(definition, rows) {
  return (definition.summaryColumns || []).map((column) => ({
    column,
    label: `Total ${column}`,
    value: rows.reduce((sum, row) => {
      const value = Number(row[column]);
      return Number.isFinite(value) ? sum + value : sum;
    }, 0)
  }));
}

function summaryLabel(report) {
  if (!report.summary?.length) return '';
  return report.summary.map((total) => `${total.label}: ${displayValue(total.value)}`).join(' · ');
}

export async function fetchExportRows(key, query, user) {
  if (key === PORTAL_EXPORT_KEY) {
    if (!canExport(user, key)) {
      const error = new Error('You do not have permission to export this report.');
      error.status = 403;
      throw error;
    }
    return fetchPortalRequisitions(query, user);
  }
  const definition = EXPORT_DEFINITIONS[key];
  if (!definition) {
    const error = new Error('Unknown export.');
    error.status = 404;
    throw error;
  }
  if (!canExport(user, key)) {
    const error = new Error('You do not have permission to export this report.');
    error.status = 403;
    throw error;
  }
  const filter = parseDateFilter(query, definition.dateFields, { defaultField: definition.defaultField });
  if (filter.error) {
    const error = new Error(filter.error);
    error.status = 400;
    throw error;
  }
  const dateParams = [];
  const textParams = [];
  const dateClause = dateFilterClause(filter, definition.dateFields, dateParams);
  const textClause = textFilterClause(definition, query, textParams);
  const scope = await reportScope(definition, query, user);

  // The Bin Card ledger binds the item before its date filter, then binds the
  // same item again in the transaction branch. Other reports append their
  // scope predicates at the shared filter placeholder.
  const isBinCard = definition.scope === 'bin-card-item';
  const params = isBinCard
    ? [scope.params[0], ...dateParams, ...textParams, ...scope.params.slice(1)]
    : [...dateParams, ...textParams, ...scope.params];
  const clause = dateClause + textClause + (isBinCard ? '' : scope.clause);
  const sql = applySort(
    definition.sql
      .replace('{{dateFilter}}', clause)
      .replace('{{scopeFilter}}', scope.clause),
    definition,
    query
  );
  const [queryRows] = await pool.query(sql, params);
  const rows = formatRequisitionReportRows(queryRows, definition.requisitionColumn, definition.displayReference);

  return {
    label: definition.label,
    rows,
    summary: summaryTotals(definition, rows),
    dateField: filter.field,
    from: query.from || '',
    to: query.to || '',
    filters: describeFilters(definition, query, filter),
    ...await reportFormatting()
  };
}

function drawBrand(doc) {
  const logo = logoPath();
  const margin = 40;
  if (logo) {
    try {
      doc.image(logo, margin, 34, { width: 52, height: 52, fit: [52, 52], contain: true });
    } catch { /* Branding is optional if the asset cannot be read. */ }
  }
  const textX = logo ? margin + 62 : margin;
  doc.font('Helvetica-Bold').fontSize(17).fillColor(THEME.green).text(BRAND.organization, textX, 38);
  doc.font('Helvetica-Bold').fontSize(11).fillColor(THEME.ink).text(BRAND.title, textX, 60);
  doc.font('Helvetica').fontSize(8).fillColor(THEME.ink).text(BRAND.caption, textX, 78);
  doc.moveTo(margin, 98).lineTo(doc.page.width - margin, 98).strokeColor(THEME.green).stroke();
}

export async function renderPdf(report, reference = '') {
  const doc = new PDFDocument({
    size: 'A4', layout: 'landscape', margin: 40, bufferPages: true,
    info: { Title: report.label, Author: BRAND.organization }
  });
  const chunks = [];
  doc.on('data', (chunk) => chunks.push(chunk));
  const done = new Promise((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  drawBrand(doc);
  let y = 116;
  doc.font('Helvetica-Bold').fontSize(15).fillColor(THEME.ink).text(reference ? `${report.label}: ${reference}` : report.label, 40, y);
  y += 22;
  doc.font('Helvetica').fontSize(9).fillColor(THEME.ink)
    .text(`Applied filters: ${report.filters || 'None'}`, 40, y, { width: doc.page.width - 80 });
  y += 18;
  if (report.from || report.to) {
    doc.font('Helvetica').fontSize(9).fillColor(THEME.ink)
      .text(`Filtered by ${report.dateField}: ${report.from || 'beginning'} to ${report.to || 'today'}`, 40, y);
    y += 18;
  }
  doc.font('Helvetica').fontSize(9).fillColor(THEME.ink)
    .text(`Generated ${new Date().toISOString().replace('T', ' ').slice(0, 16)} UTC`, 40, y);
  y += 18;
  if (summaryLabel(report)) {
    doc.font('Helvetica-Bold').fontSize(9).fillColor(THEME.ink)
      .text(`Totals: ${summaryLabel(report)}`, 40, y, { width: doc.page.width - 80 });
    y += 22;
  }

  const columns = Object.keys(report.rows[0] || { Generated: '' });
  const usableWidth = doc.page.width - 80;
  const cellPadding = 4;
  const cellValues = report.rows.map((row) => columns.map((column) => exportFormatValue(row[column], column, report)));

  // Measure the longest unbreakable word in every header and cell so each column is
  // wide enough to read without splitting words; longer values wrap onto extra lines.
  const longestSegment = (text) => Math.max(0, ...String(text ?? '').split(/\s+|(?<=-)/).map((part) => doc.widthOfString(part)));
  function measure(size) {
    doc.font('Helvetica-Bold').fontSize(size);
    const headerWord = columns.map((column) => longestSegment(String(column).toUpperCase()));
    doc.font('Helvetica').fontSize(size);
    const minWidths = [];
    const idealWidths = [];
    columns.forEach((column, index) => {
      let full = doc.widthOfString(String(column));
      let word = headerWord[index];
      for (const values of cellValues) {
        const text = String(values[index] ?? '');
        const width = doc.widthOfString(text);
        full = Math.max(full, width);
        // Amounts and other numeric values stay on one line instead of breaking at a comma.
        const unbreakable = isMoneyColumn(column) || /^[A-Z]{0,4}\s?[\d.,-]+$/.test(text);
        word = Math.max(word, unbreakable ? width : longestSegment(text));
      }
      const min = Math.max(40, word + cellPadding * 2 + 2);
      minWidths.push(min);
      idealWidths.push(Math.max(min, Math.min(full + cellPadding * 2 + 2, 170)));
    });
    return { minWidths, idealWidths, minTotal: minWidths.reduce((sum, width) => sum + width, 0) };
  }
  let fontSize = 8;
  let measured = measure(fontSize);
  if (measured.minTotal > usableWidth) {
    fontSize = 7;
    measured = measure(fontSize);
  }
  const lineHeight = fontSize + 3;
  const { minWidths, idealWidths } = measured;
  const idealTotal = idealWidths.reduce((sum, width) => sum + width, 0);
  let widths;
  if (idealTotal > usableWidth) {
    // Shrink only the columns that have slack above their minimum width.
    if (measured.minTotal >= usableWidth) {
      widths = minWidths.map((width) => width * (usableWidth / measured.minTotal));
    } else {
      const slack = idealTotal - measured.minTotal;
      const needed = idealTotal - usableWidth;
      widths = idealWidths.map((width, index) => width - (width - minWidths[index]) * (needed / slack));
    }
  } else {
    const extra = usableWidth - idealTotal;
    widths = idealWidths.map((width) => width + extra * (width / idealTotal));
  }

  function textHeight(text, width, font) {
    doc.font(font).fontSize(fontSize);
    return doc.heightOfString(String(text ?? ''), { width: Math.max(10, width - cellPadding * 2), lineGap: 1 });
  }

  function drawHeader() {
    const height = Math.max(...columns.map((column, index) => textHeight(String(column).toUpperCase(), widths[index], 'Helvetica-Bold'))) + 12;
    doc.font('Helvetica-Bold').fontSize(fontSize).fillColor(THEME.ink);
    let x = 40;
    for (const [index, column] of columns.entries()) {
      doc.text(String(column).toUpperCase(), x + cellPadding, y + 6, { width: Math.max(10, widths[index] - cellPadding * 2), lineGap: 1 });
      x += widths[index];
    }
    y += height;
    doc.moveTo(40, y).lineTo(doc.page.width - 40, y).strokeColor(THEME.border).stroke();
  }

  drawHeader();
  doc.font('Helvetica').fontSize(fontSize).fillColor(THEME.ink);
  cellValues.forEach((values, rowIndex) => {
    const rowHeight = Math.max(lineHeight, ...values.map((value, index) => textHeight(value, widths[index], 'Helvetica'))) + 12;
    if (y + rowHeight > doc.page.height - 52) {
      doc.addPage({ layout: 'landscape' });
      y = 46;
      drawBrand(doc);
      y = 116;
      drawHeader();
      doc.font('Helvetica').fontSize(fontSize).fillColor(THEME.ink);
    }
    if (rowIndex % 2 === 1) {
      doc.save().rect(40, y, usableWidth, rowHeight).fill(THEME.surface).restore();
    }
    let x = 40;
    for (const [index] of columns.entries()) {
      doc.font('Helvetica').fontSize(fontSize).fillColor(THEME.ink)
        .text(String(values[index] ?? ''), x + cellPadding, y + 6, { width: Math.max(10, widths[index] - cellPadding * 2), lineGap: 1 });
      x += widths[index];
    }
    y += rowHeight;
    doc.moveTo(40, y).lineTo(doc.page.width - 40, y).strokeColor(THEME.border).lineWidth(0.3).stroke();
  });

  const pages = doc.bufferedPageRange();
  for (let index = pages.start; index < pages.start + pages.count; index += 1) {
    doc.switchToPage(index);
    // The footer sits inside the bottom margin; drop the margin so pdfkit does not
    // open a blank extra page while writing it.
    const bottomMargin = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.font('Helvetica').fontSize(8).fillColor(THEME.ink)
      .text(`Page ${index - pages.start + 1} of ${pages.count}`, 40, doc.page.height - 32, { width: doc.page.width - 80, align: 'right', lineBreak: false });
    doc.page.margins.bottom = bottomMargin;
  }
  doc.end();
  return done;
}

export async function renderXlsx(report, reference = '') {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = BRAND.organization;
  workbook.title = report.label;
  workbook.created = new Date();
  const sheet = workbook.addWorksheet(safeSheetName(report.label), {
    views: [{ state: 'frozen', ySplit: 8 }]
  });

  const logo = logoPath();
  if (logo) {
    try {
      const imageId = workbook.addImage({ filename: logo, extension: 'png' });
      sheet.addImage(imageId, { tl: { col: 0, row: 0 }, ext: { width: 68, height: 68 } });
    } catch { /* Branding image is optional if the source asset is unavailable. */ }
  }
  sheet.getCell('B2').value = BRAND.organization;
  sheet.getCell('B2').font = { bold: true, size: 16, color: { argb: XLSX_INK } };
  sheet.getCell('B3').value = BRAND.title;
  sheet.getCell('B3').font = { bold: true, size: 11, color: { argb: XLSX_INK } };
  sheet.getCell('B4').value = BRAND.caption;
  sheet.getCell('B4').font = { size: 9, color: { argb: XLSX_INK } };
  sheet.getCell('B5').value = reference ? `${report.label}: ${reference}` : report.label;
  sheet.getCell('B5').font = { bold: true, size: 11 };
  sheet.getCell('B6').value = `Applied filters: ${report.filters || 'None'} · Generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  sheet.getCell('B6').font = { size: 9, color: { argb: XLSX_INK } };
  if (summaryLabel(report)) {
    sheet.getCell('B7').value = `Totals: ${summaryLabel(report)}`;
    sheet.getCell('B7').font = { bold: true, size: 9, color: { argb: XLSX_INK } };
  }

  const columns = report.rows.length ? Object.keys(report.rows[0]) : ['No records found'];
  const headerRow = sheet.getRow(8);
  columns.forEach((column, index) => {
    const cell = headerRow.getCell(index + 1);
    cell.value = column;
    cell.font = { bold: true, color: { argb: XLSX_INK } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XLSX_HEADER_FILL } };
    cell.alignment = { vertical: 'middle' };
    const longest = report.rows.reduce((max, row) => {
      const value = xlsxCellValue(row[column], column, report);
      const text = value instanceof Date ? 'dd/mm/yyyy hh:mm' : String(value ?? '');
      return Math.max(max, ...text.split('\n').map((line) => line.length));
    }, column.length);
    sheet.getColumn(index + 1).width = Math.min(48, Math.max(14, longest + 4));
  });
  headerRow.height = 22;

  report.rows.forEach((row) => {
    const values = columns.map((column) => xlsxCellValue(row[column], column, report));
    const sheetRow = sheet.addRow(values);
    sheetRow.eachCell((cell) => {
      const column = columns[cell.col - 1];
      cell.alignment = { vertical: 'top', wrapText: true };
      cell.border = { bottom: { style: 'hair', color: { argb: XLSX_BORDER } } };
      const format = xlsxNumberFormat(column, report);
      if (format && typeof cell.value === 'number') cell.numFmt = format;
      else if (cell.value instanceof Date) cell.numFmt = 'dd/mm/yyyy hh:mm';
    });
  });
  sheet.autoFilter = {
    from: { row: 8, column: 1 },
    to: { row: Math.max(8, 8 + report.rows.length), column: columns.length }
  };
  sheet.headerFooter.oddFooter = '&CPage &P of &N';
  return workbook.xlsx.writeBuffer();
}
