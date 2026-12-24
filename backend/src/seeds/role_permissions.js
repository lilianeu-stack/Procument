export const accessRolePermissions = {
  admin: [
    'review_procurement_requests', 'read_payments', 'manage_payments', 'read_messages',
    'send_messages', 'read_notifications', 'create_notifications', 'manage_notifications', 'read_audit_logs',
    'manage_invoices', 'manage_requisition_decisions', 'approve_purchase_orders',
    'read_department_users', 'read_document_archive'
  ],
  supervisor: [
    'read_department_users', 'read_inventory', 'read_messages', 'send_messages',
    'read_notifications', 'create_notifications', 'create_requisitions'
  ],
  approver: ['read_payments', 'read_messages', 'send_messages', 'read_notifications', 'create_notifications'],
  procurement: [
    'review_procurement_requests', 'read_inventory', 'manage_invoices', 'read_messages',
    'send_messages', 'read_notifications', 'create_notifications'
  ],
  storekeeper: [
    'read_inventory', 'read_department_users', 'read_messages', 'send_messages', 'read_notifications', 'create_notifications'
  ],
  finance: [
    'read_payments', 'manage_payments', 'read_messages', 'send_messages', 'read_notifications', 'create_notifications'
  ],
  petty_cash: ['read_payments', 'manage_payments', 'read_emergency_payments', 'manage_emergency_payments', 'read_messages', 'send_messages', 'read_notifications', 'create_notifications', 'manage_notifications'],
  auditor: ['read_audit_logs', 'read_notifications', 'create_notifications'],

  committee: ['read_messages', 'send_messages', 'read_notifications', 'create_notifications']
};

const defaultRolePermissions = {
  admin: ['manage_settings', 'manage_terms', 'manage_users', 'manage_calendar_settings', 'manage_roles', 'manage_permissions', 'read_users', 'manage_inventory', 'manage_goods_receipts', 'manage_suppliers', 'manage_rfqs', 'review_quotations', 'manage_purchase_orders', 'review_invoices'],
  supervisor: ['read_profile', 'manage_profile', 'read_requisitions', 'create_requisitions', 'review_requisitions', 'review_goods_receipts'],
  approver: ['read_profile', 'manage_profile', 'review_requisitions'],
  procurement: ['read_profile', 'manage_profile', 'read_users', 'manage_suppliers', 'manage_rfqs', 'review_quotations', 'manage_purchase_orders'],
  storekeeper: ['read_profile', 'manage_profile', 'manage_inventory', 'manage_goods_receipts'],

  finance: ['read_profile', 'manage_profile', 'review_invoices'],
  petty_cash: ['read_profile', 'manage_profile'],
  auditor: ['read_profile', 'manage_profile'],
  committee: ['read_profile', 'manage_profile', 'review_quotations']
};

// Every built-in role gets its baseline permissions plus its feature-access
// grants. Deriving the keys from both maps keeps roles that only appear in
// accessRolePermissions (such as petty_cash) from being silently skipped.
export const rolePermissions = Object.fromEntries(
  [...new Set([...Object.keys(defaultRolePermissions), ...Object.keys(accessRolePermissions)])]
    .map((role) => [
      role,
      [...new Set([...(defaultRolePermissions[role] || []), ...(accessRolePermissions[role] || [])])]
    ])
);
