export const REQUEST_TYPE_OPTIONS = [
  {
    value: 'GOODS',
    label: 'Goods',
    description: 'Physical items and materials that may need procurement, receiving, inventory registration or stock management.'
  },
  {
    value: 'SERVICE',
    label: 'Service',
    description: 'Non-physical services such as maintenance, repairs, consultancy, training or professional services.'
  }
];

export function normalizeRequestType(value) {
  const type = String(value ?? '').trim().toUpperCase();
  return REQUEST_TYPE_OPTIONS.some((option) => option.value === type) ? type : '';
}

export function requestTypeLabel(value) {
  const type = normalizeRequestType(value);
  return REQUEST_TYPE_OPTIONS.find((option) => option.value === type)?.label || 'Not selected';
}

export function destinationForRequestType(value) {
  const type = normalizeRequestType(value);
  if (type === 'GOODS') return 'Procurement';
  if (type === 'SERVICE') return 'Finance';
  return '';
}
