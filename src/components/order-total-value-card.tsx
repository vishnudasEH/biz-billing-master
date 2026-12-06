import { useMemo, useState } from "react";
import { IndianRupee } from "lucide-react";
import {
  computeOrderTotalForPeriod,
  formatINR,
  formatMonthYearLabel,
  getAvailableYears,
  getCurrentBusinessYearMonth,
  getJobCreatedDate,
  MONTH_NAMES,
  type TotalValuePeriod,
} from "@/lib/invoice-calc";
import type { Job } from "@/lib/types";

export function OrderTotalValueCard({
  jobs,
  defaultPeriod = "all",
  className = "",
}: {
  jobs: Job[];
  defaultPeriod?: TotalValuePeriod;
  className?: string;
}) {
  const current = getCurrentBusinessYearMonth();
  const [period, setPeriod] = useState<TotalValuePeriod>(defaultPeriod);
  const [selectedYear, setSelectedYear] = useState<number>(current.year);
  const [selectedMonth, setSelectedMonth] = useState<number>(current.month);

  const availableYears = useMemo(
    () => getAvailableYears(jobs.map((j) => getJobCreatedDate(j))),
    [jobs],
  );

  const stats = useMemo(
    () => computeOrderTotalForPeriod(jobs, period, selectedYear, selectedMonth),
    [jobs, period, selectedYear, selectedMonth],
  );

  const periodLabel =
    period === "all"
      ? "All-Time Total"
      : period === "monthly"
        ? formatMonthYearLabel(selectedYear, selectedMonth)
        : `Year ${selectedYear}`;

  return (
    <div className={`rounded-xl border bg-card p-4 shadow-xs ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-muted-foreground">
          <IndianRupee className="h-4 w-4 text-amber-600 shrink-0" />
          <span className="text-xs font-semibold uppercase tracking-wider">Total Order Value</span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <select
            aria-label="Total value period view"
            className="h-8 rounded-md border border-input bg-background px-2.5 text-xs font-medium text-foreground"
            value={period}
            onChange={(e) => setPeriod(e.target.value as TotalValuePeriod)}
          >
            <option value="all">All-Time Total</option>
            <option value="monthly">Monthly Total</option>
            <option value="annual">Annual Total</option>
          </select>

          {period === "monthly" && (
            <select
              aria-label="Total value month"
              className="h-8 rounded-md border border-input bg-background px-2 text-xs font-medium text-foreground"
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(Number(e.target.value))}
            >
              {MONTH_NAMES.map((name, idx) => (
                <option key={name} value={idx + 1}>
                  {name}
                </option>
              ))}
            </select>
          )}

          {(period === "monthly" || period === "annual") && (
            <select
              aria-label="Total value year"
              className="h-8 rounded-md border border-input bg-background px-2 text-xs font-mono font-medium text-foreground"
              value={selectedYear}
              onChange={(e) => setSelectedYear(Number(e.target.value))}
            >
              {availableYears.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      <div className="mt-2.5 flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-display text-2xl sm:text-3xl font-bold font-mono tnum text-foreground">
          ₹{formatINR(stats.totalValue)}
        </span>
        <span className="text-xs font-medium text-muted-foreground">
          {stats.count} order{stats.count === 1 ? "" : "s"} · {periodLabel}
        </span>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 border-t pt-2 text-[11px] text-muted-foreground">
        <span>
          Completed / Delivered:{" "}
          <strong className="font-mono text-emerald-700 dark:text-emerald-400">
            {stats.completedCount}
          </strong>
        </span>
        <span>
          Pending / In Progress:{" "}
          <strong className="font-mono text-amber-700 dark:text-amber-400">
            {stats.pendingCount}
          </strong>
        </span>
      </div>
    </div>
  );
}
