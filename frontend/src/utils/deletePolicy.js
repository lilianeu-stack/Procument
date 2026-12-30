const DEPARTMENT_DEPENDENCIES = [
  ['childCount', 'subdepartment(s)'],
  ['userCount', 'user(s)'],
  ['requisitionCount', 'requisition(s)'],
  ['storeRequestCount', 'store request(s)'],
  ['itemCount', 'inventory item(s)'],
  ['stockMovementCount', 'stock movement(s)'],
  ['messageCount', 'message(s)']
];

export function departmentDependencyCounts(department = {}) {
  return DEPARTMENT_DEPENDENCIES
    .map(([key, label]) => ({ key, label, count: Math.max(0, Number(department[key]) || 0) }))
    .filter((dependency) => dependency.count > 0);
}

export function departmentDependencyText(department) {
  const dependencies = departmentDependencyCounts(department);
  if (!dependencies.length) {
    return 'The department, its directly linked records, assigned user accounts, and records tied to those users will be permanently deleted.';
  }
  const childCount = Math.max(0, Number(department.childCount) || 0);
  const childrenText = childCount
    ? `This department contains ${childCount} subdepartment(s), which must be moved or deleted first.`
    : '';
  const records = dependencies.filter((dependency) => dependency.key !== 'childCount');
  const recordsText = records.length
    ? `This department is referenced by ${records.map(({ count, label }) => `${count} ${label}`).join(', ')}. The department, directly linked records, assigned users, and records tied to those users will be permanently deleted, including records in other departments.`
    : '';
  return [childrenText, recordsText || 'The department, its directly linked records, assigned user accounts, and records tied to those users will be permanently deleted.'].filter(Boolean).join(' ');
}
