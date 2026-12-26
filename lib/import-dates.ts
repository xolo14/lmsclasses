/**
 * Date parsing for spreadsheet imports. Dates without a time are stored as UTC
 * midnight, matching what `new Date("yyyy-mm-dd")` produced for the template rows.
 */

const MS_PER_DAY = 86_400_000;
// Excel's day 0 (serial 0 = 30 Dec 1899 once the fictitious 29 Feb 1900 is skipped).
const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30);

function fromParts(year: number, month: number, day: number): Date | null {
  const d = new Date(Date.UTC(year, month - 1, day));
  // Reject overflow such as 31/02/2026 instead of rolling into March.
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) {
    return null;
  }
  return d;
}

function fromExcelSerial(serial: number): Date | null {
  // 1 = 1 Jan 1900, 2958465 = 31 Dec 9999 (Excel's own limits).
  if (!Number.isFinite(serial) || serial < 1 || serial > 2958465) return null;
  return new Date(EXCEL_EPOCH_MS + Math.round(serial * 86_400) * 1000);
}

export type ImportDateResult = { ok: true; date: Date | null } | { ok: false };

/**
 * Accepts Excel serial numbers, ISO strings (yyyy-mm-dd, optionally with time) and
 * day-first text (dd/mm/yyyy, dd-mm-yyyy, dd.mm.yyyy). Empty input is `{ ok: true, date: null }`;
 * anything non-empty that cannot be read is `{ ok: false }`.
 */
export function parseImportDate(input: unknown): ImportDateResult {
  if (input === undefined || input === null) return { ok: true, date: null };

  if (input instanceof Date) {
    return isNaN(input.getTime()) ? { ok: false } : { ok: true, date: input };
  }

  if (typeof input === "number") {
    const d = fromExcelSerial(input);
    return d ? { ok: true, date: d } : { ok: false };
  }

  const text = String(input).trim();
  if (!text) return { ok: true, date: null };

  // Serial number that arrived as text.
  if (/^\d+(\.\d+)?$/.test(text)) {
    const d = fromExcelSerial(Number(text));
    return d ? { ok: true, date: d } : { ok: false };
  }

  // Day-first: dd/mm/yyyy, dd-mm-yyyy, dd.mm.yyyy
  const dayFirst = text.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/);
  if (dayFirst) {
    const d = fromParts(Number(dayFirst[3]), Number(dayFirst[2]), Number(dayFirst[1]));
    return d ? { ok: true, date: d } : { ok: false };
  }

  // Year-first date only: yyyy-mm-dd, yyyy/mm/dd
  const yearFirst = text.match(/^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})$/);
  if (yearFirst) {
    const d = fromParts(Number(yearFirst[1]), Number(yearFirst[2]), Number(yearFirst[3]));
    return d ? { ok: true, date: d } : { ok: false };
  }

  // Full ISO timestamp, or text with a month name ("1 Oct 2026"). Purely numeric
  // forms are excluded above so the engine never guesses month/day order.
  if (/^\d{4}-\d{2}-\d{2}T/.test(text) || /[a-z]{3}/i.test(text)) {
    const d = new Date(text);
    if (!isNaN(d.getTime())) return { ok: true, date: d };
  }

  return { ok: false };
}
