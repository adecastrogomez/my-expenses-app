import { describe, it, expect } from 'vitest';
import { addMonths, periodsBetween, occurrenceDate } from '../src/services/recurrence.js';

describe('recurrence', () => {
  it('suma meses cruzando de año', () => {
    expect(addMonths('2026-11', 3)).toBe('2027-02');
    expect(addMonths('2026-01', -1)).toBe('2025-12');
  });
  it('lista los periodos incluyendo extremos', () => {
    expect(periodsBetween('2026-11', '2027-01')).toEqual(['2026-11', '2026-12', '2027-01']);
    expect(periodsBetween('2026-05', '2026-04')).toEqual([]);
  });
  it('mantiene el día de inicio', () => {
    expect(occurrenceDate('2026-01-15', '2026-04')).toBe('2026-04-15');
  });
  it('usa el último día del mes cuando el día no existe', () => {
    expect(occurrenceDate('2026-01-31', '2026-02')).toBe('2026-02-28');
    expect(occurrenceDate('2026-01-31', '2026-04')).toBe('2026-04-30');
    expect(occurrenceDate('2028-01-30', '2028-02')).toBe('2028-02-29');
  });
});
