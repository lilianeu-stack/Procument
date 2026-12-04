export const accessRolePermissions = {
  admin: [
    'review_procurement_requests', 'read_payments', 'manage_payments', 'read_messages',
    'send_messages', 'read_notifications', 'manage_notifications', 'read_audit_logs',
    'manage_invoices', 'manage_requisition_decisions', 'approve_purchase_orders',
    'read_department_users'
  ],
  supervisor: ['read_department_users', 'read_inventory', 'read_messages', 'send_messages', 'read_notifications'],
  requestor: ['read_messages', 'send_messages', 'read_notifications'],
  approver: ['read_payments', 'read_messages', 'send_messages', 'read_notifications'],
  procurement: [
    'review_procurement_requests', 'read_inventory', 'manage_invoices', 'read_messages',
    'send_messages', 'read_notifications'
  ],
  storekeeper: [
    'read_inventory', 'read_department_users', 'read_messages', 'send_messages', 'read_notifications'
  ],
  finance: [
    'read_payments', 'manage_payments', 'read_messages', 'send_messages', 'read_notifications'
  ],
  petty_cash: ['read_payments', 'manage_payments', 'read_messages', 'send_messages', 'read_notifications', 'manage_notifications'],
  auditor: ['read_audit_logs'],
  committee: ['read_messages', 'send_messages', 'read_notifications']
};

const defaultRolePermissions = {
  admin: ['manage_settings', 'manage_terms', 'manage_users', 'manage_calendar_settings', 'manage_roles', 'manage_permissions', 'read_users', 'manage_inventory', 'manage_suppliers', 'manage_rfqs', 'review_quotations', 'manage_purchase_orders', 'review_invoices'],
  supervisor: ['read_profile', 'manage_profile', 'read_requisitions', 'review_requisitions'],
  requestor: ['read_profile', 'manage_profile', 'read_requisitions', 'create_requisitions'],
  approver: ['read_profile', 'manage_profile', 'review_requisitions'],
  procurement: ['read_profile', 'manage_profile', 'read_users', 'manage_suppliers', 'manage_rfqs', 'review_quotations', 'manage_purchase_orders'],
  storekeeper: ['read_profile', 'manage_profile', 'manage_inventory'],
  finance: ['read_profile', 'manage_profile', 'review_invoices'],
  auditor: ['read_profile', 'manage_profile'],
  committee: ['read_profile', 'manage_profile', 'review_quotations']
};

export const rolePermissions = Object.fromEntries(
  Object.entries(defaultRolePermissions).map(([role, permissionSlugs]) => [
    role,
    [...new Set([...permissionSlugs, ...(accessRolePermissions[role] || [])])]
  ])
);
