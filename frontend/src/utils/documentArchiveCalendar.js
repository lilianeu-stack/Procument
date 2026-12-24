export function weekStartForDate(value) {
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return null;
  const mondayOffset = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - mondayOffset);
  return date.toISOString().slice(0, 10);
}

export function weekEndForDate(startDate) {
  const date = new Date(`${startDate}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return null;
  date.setUTCDate(date.getUTCDate() + 6);
  return date.toISOString().slice(0, 10);
}

export function groupDaysIntoWeeks(days, selectedYear, selectedMonth) {
  const selectedMonthKey = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;
  const groups = new Map();
  for (const day of days) {
    const startDate = weekStartForDate(day.date);
    if (!startDate) continue;
    const group = groups.get(startDate) || {
      startDate,
      endDate: weekEndForDate(startDate),
      total: 0
    };
    if (day.date.startsWith(`${selectedMonthKey}-`)) {
      group.total += Number(day.total) || 0;
    }
    groups.set(startDate, group);
  }
  return [...groups.values()]
    .sort((left, right) => left.startDate.localeCompare(right.startDate))
    .map((week, index) => ({ ...week, week: index + 1 }));
}
