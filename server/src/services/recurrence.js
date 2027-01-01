/** Un periodo es un mes en formato 'YYYY-MM'. */
export const currentPeriod = () => new Date().toISOString().slice(0, 7);
export const periodOf = (date) => date.slice(0, 7);

export function addMonths(period, n) {
  const [y, m] = period.split('-').map(Number);
  const total = y * 12 + (m - 1) + n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

/** Periodos desde `from` hasta `to`, ambos incluidos. */
export function periodsBetween(from, to) {
  const list = [];
  for (let p = from; p <= to; p = addMonths(p, 1)) list.push(p);
  return list;
}

/**
 * Fecha de la repetición en `period`: el mismo día que `startDate`.
 * Si ese mes no tiene ese día (p. ej. 31), el último día del mes.
 */
export function occurrenceDate(startDate, period) {
  const [y, m] = period.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const day = Math.min(Number(startDate.slice(8, 10)), last);
  return `${period}-${String(day).padStart(2, '0')}`;
}
