import type { Invoice, Job, LineItem, TaxType } from "./types";

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function determineTaxType(shopStateCode: string, customerStateCode: string): TaxType {
  const a = (shopStateCode || "").trim();
  const b = (customerStateCode || "").trim();
  if (!a || !b) return "CGST_SGST";
  return a === b ? "CGST_SGST" : "IGST";
}

export interface Totals {
  taxableValue: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  roundOff: number;
  totalAmount: number;
}

/** gstRate is the TOTAL GST %, e.g. 18 → CGST 9 + SGST 9, or IGST 18. */
export function computeTotals(lineItems: LineItem[], taxType: TaxType, gstRate: number): Totals {
  const taxableValue = round2(lineItems.reduce((s, li) => s + (Number(li.amount) || 0), 0));
  let cgstAmount = 0;
  let sgstAmount = 0;
  let igstAmount = 0;
  if (taxType === "IGST") {
    igstAmount = round2((taxableValue * gstRate) / 100);
  } else {
    cgstAmount = round2((taxableValue * (gstRate / 2)) / 100);
    sgstAmount = round2((taxableValue * (gstRate / 2)) / 100);
  }
  const gross = round2(taxableValue + cgstAmount + sgstAmount + igstAmount);
  const totalAmount = Math.round(gross);
  const roundOff = round2(totalAmount - gross);
  return { taxableValue, cgstAmount, sgstAmount, igstAmount, roundOff, totalAmount };
}

export function gstRateOf(inv: Pick<Invoice, "taxType" | "cgstRate" | "igstRate">): number {
  return inv.taxType === "IGST" ? inv.igstRate : inv.cgstRate * 2;
}

/** Suggest next invoice number: takes the max numeric suffix and increments. */
export function nextInvoiceNo(existing: string[], prefix = ""): string {
  let max = 0;
  for (const no of existing) {
    const m = no.match(/(\d+)\s*$/);
    if (m?.[1]) max = Math.max(max, parseInt(m[1], 10));
  }
  return `${prefix}${String(max + 1).padStart(3, "0")}`;
}

// ---------- Number to words (Indian system) ----------
const ONES = [
  "",
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
  "Nine",
  "Ten",
  "Eleven",
  "Twelve",
  "Thirteen",
  "Fourteen",
  "Fifteen",
  "Sixteen",
  "Seventeen",
  "Eighteen",
  "Nineteen",
];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function twoDigits(n: number): string {
  if (n < 20) return ONES[n] ?? "";
  const t = Math.floor(n / 10);
  const o = n % 10;
  return (TENS[t] ?? "") + (o ? " " + (ONES[o] ?? "") : "");
}

function threeDigits(n: number): string {
  const h = Math.floor(n / 100);
  const rest = n % 100;
  const parts: string[] = [];
  if (h) parts.push((ONES[h] ?? "") + " Hundred");
  if (rest) parts.push(twoDigits(rest));
  return parts.join(" ");
}

export function numberToWordsIndian(num: number): string {
  if (!Number.isFinite(num)) return "";
  num = Math.floor(Math.abs(num));
  if (num === 0) return "Zero";
  const crore = Math.floor(num / 10_000_000);
  const lakh = Math.floor((num % 10_000_000) / 100_000);
  const thousand = Math.floor((num % 100_000) / 1000);
  const hundred = num % 1000;
  const parts: string[] = [];
  if (crore) parts.push(numberToWordsIndian(crore) + " Crore");
  if (lakh) parts.push(twoDigits(lakh) + " Lakh");
  if (thousand) parts.push(twoDigits(thousand) + " Thousand");
  if (hundred) parts.push(threeDigits(hundred));
  return parts.join(" ");
}

/** e.g. 1234.50 → "INR One Thousand Two Hundred Thirty Four and Fifty Paise Only" */
export function amountInWords(total: number): string {
  const rupees = Math.floor(total);
  const paise = Math.round((total - rupees) * 100);
  let s = "INR " + numberToWordsIndian(rupees);
  if (paise) s += " and " + twoDigits(paise) + " Paise";
  return s + " Only";
}

export function formatINR(n: number, opts: { decimals?: number } = {}): string {
  const d = opts.decimals ?? 2;
  return new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  }).format(n || 0);
}

export function formatDate(iso?: string | null): string {
  if (!iso) return "";
  const [y, m, d] = iso.split("-");
  if (!y || !m || !d) return iso;
  return `${d}-${m}-${y}`;
}

export const BUSINESS_TIMEZONE = "Asia/Kolkata";

export const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

export const MONTH_SHORT_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** Current calendar date in business timezone (Asia/Kolkata), formatted YYYY-MM-DD. */
export function todayISO(now: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: BUSINESS_TIMEZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(now);
    const y = parts.find((p) => p.type === "year")?.value;
    const m = parts.find((p) => p.type === "month")?.value;
    const d = parts.find((p) => p.type === "day")?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // fallback below
  }
  return now.toISOString().slice(0, 10);
}

/** Normalizes YYYY-MM-DD, YYYY/MM/DD, or ISO timestamp string to YYYY-MM-DD, returning "" if invalid. */
export function normalizeISODate(raw?: string | null): string {
  if (!raw || typeof raw !== "string") return "";
  const trimmed = raw.trim();
  const match = trimmed.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (!match) return "";
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return "";
  const maxDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > maxDay) return "";
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Canonical job order creation date (YYYY-MM-DD). */
export function getJobCreatedDate(job: Pick<Job, "date" | "dateCreated" | "createdAt">): string {
  return (
    normalizeISODate(job.date) ||
    normalizeISODate(job.dateCreated) ||
    normalizeISODate(job.createdAt)
  );
}

/** Canonical job order completion date (YYYY-MM-DD). Strictly reads stored dateCompleted; never fabricates a date. */
export function getJobCompletedDate(job: Pick<Job, "dateCompleted">): string {
  return normalizeISODate(job.dateCompleted);
}

/** Pure timezone-safe calendar month arithmetic (1-based month: 1..12). */
export function shiftYearMonth(
  year: number,
  month: number,
  deltaMonths: number,
): { year: number; month: number } {
  const totalMonths = Math.trunc(year) * 12 + (Math.trunc(month) - 1) + Math.trunc(deltaMonths);
  const nextYear = Math.floor(totalMonths / 12);
  const nextMonth = (((totalMonths % 12) + 12) % 12) + 1;
  return { year: nextYear, month: nextMonth };
}

/** Returns exact inclusive start/end ISO date strings for a calendar month (1-12), handling leap years accurately. */
export function getMonthDateBounds(year: number, month: number): { start: string; end: string } {
  const m = Math.max(1, Math.min(12, Math.trunc(month)));
  const y = Math.trunc(year);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mm = String(m).padStart(2, "0");
  const dd = String(lastDay).padStart(2, "0");
  return {
    start: `${y}-${mm}-01`,
    end: `${y}-${mm}-${dd}`,
  };
}

/** Returns inclusive start and exclusive next-month start ISO dates: [start, endExclusive). */
export function getMonthHalfOpenBounds(
  year: number,
  month: number,
): { start: string; endExclusive: string } {
  const m = Math.max(1, Math.min(12, Math.trunc(month)));
  const y = Math.trunc(year);
  const next = shiftYearMonth(y, m, 1);
  return {
    start: `${y}-${String(m).padStart(2, "0")}-01`,
    endExclusive: `${next.year}-${String(next.month).padStart(2, "0")}-01`,
  };
}

/** True if normalized ISO date falls strictly within [start, nextMonthStart) for calendar year and 1-based month (1-12). */
export function isDateInMonth(
  rawDate: string | null | undefined,
  year: number,
  month: number,
): boolean {
  const d = normalizeISODate(rawDate);
  if (!d) return false;
  const { start, endExclusive } = getMonthHalfOpenBounds(year, month);
  return d >= start && d < endExclusive;
}

/** True if normalized ISO date falls strictly within [YYYY-01-01, (YYYY+1)-01-01). */
export function isDateInYear(rawDate: string | null | undefined, year: number): boolean {
  const d = normalizeISODate(rawDate);
  if (!d) return false;
  const y = Math.trunc(year);
  return d >= `${y}-01-01` && d < `${y + 1}-01-01`;
}

/** Formats e.g. (2026, 11) → "November 2026". */
export function formatMonthYearLabel(year: number, month: number): string {
  const name = MONTH_NAMES[Math.max(1, Math.min(12, Math.trunc(month))) - 1] ?? "";
  return `${name} ${Math.trunc(year)}`;
}

/** Returns current { year, month (1-12) } in business timezone. */
export function getCurrentBusinessYearMonth(now: Date = new Date()): {
  year: number;
  month: number;
} {
  const iso = todayISO(now);
  const [y, m] = iso.split("-").map(Number);
  return { year: y || now.getFullYear(), month: m || now.getMonth() + 1 };
}

/** Collects sorted unique years (descending) from ISO date strings, always including the current business year and previous year. */
export function getAvailableYears(dates: (string | null | undefined)[]): number[] {
  const currentYear = getCurrentBusinessYearMonth().year;
  const years = new Set<number>([currentYear, currentYear - 1]);
  for (const raw of dates) {
    const d = normalizeISODate(raw);
    if (d) {
      const y = Number(d.slice(0, 4));
      if (y >= 2000 && y <= 2100) years.add(y);
    }
  }
  return Array.from(years).sort((a, b) => b - a);
}

export type TotalValuePeriod = "all" | "monthly" | "annual";

export function computeOrderTotalForPeriod(
  jobs: Job[],
  period: TotalValuePeriod,
  year: number,
  month: number,
) {
  const matching = jobs.filter((job) => {
    if (period === "all") return true;
    const created = getJobCreatedDate(job);
    if (period === "monthly") return isDateInMonth(created, year, month);
    return isDateInYear(created, year);
  });

  const totalValue = round2(matching.reduce((sum, j) => sum + (Number(j.total) || 0), 0));
  const completedCount = matching.filter(
    (j) => j.status === "Completed" || j.status === "Delivered",
  ).length;
  const pendingCount = matching.length - completedCount;

  return {
    matching,
    count: matching.length,
    totalValue,
    completedCount,
    pendingCount,
  };
}
