export const rolePermissions = {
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
