import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AlertTriangle,
  BookOpen,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  FileCheck2,
  FilePlus2,
  FileText,
  IndianRupee,
  Loader2,
  RefreshCw,
  Wallet,
} from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import {
  customersApi,
  EMPTY_PROFILE,
  invoicesApi,
  jobsApi,
  paymentsApi,
  useShopProfile,
} from "@/lib/db";
import {
  formatDate,
  formatINR,
  formatMonthYearLabel,
  getAvailableYears,
  getCurrentBusinessYearMonth,
  getJobCompletedDate,
  getJobCreatedDate,
  getMonthDateBounds,
  MONTH_NAMES,
} from "@/lib/invoice-calc";
import { downloadInvoicePdf } from "@/lib/invoice-pdf";
import { pageMeta } from "@/lib/page-meta";
import {
  buildInvoicePayloadForCompletedJob,
  buildSalesBookSnapshot,
  type SalesBookJobRow,
} from "@/lib/sales-book";
import { downloadSalesBookPdf } from "@/lib/sales-book-pdf";
import type { Invoice, Job } from "@/lib/types";

export const Route = createFileRoute("/sales-book")({
  head: () =>
    pageMeta(
      "Monthly Sales Book",
      "Balaji Wood Kraft - Monthly sales register, completed orders, invoice compilation, and consolidated PDF sales book.",
    ),
  component: SalesBookPage,
});

function statusBadgeClass(status: string): string {
  switch (status) {
    case "Completed":
      return "bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-950/60 dark:text-amber-300";
    case "Delivered":
      return "bg-emerald-100 text-emerald-900 border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-300";
    case "In Progress":
      return "bg-blue-100 text-blue-900 border-blue-300 dark:bg-blue-950/60 dark:text-blue-300";
    default:
      return "bg-slate-100 text-slate-800 border-slate-300 dark:bg-slate-800 dark:text-slate-200";
  }
}

function paymentBadgeClass(status: string): string {
  switch (status) {
    case "Paid":
      return "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300";
    case "Partial":
      return "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300";
    case "No Charge":
      return "bg-muted text-muted-foreground";
    default:
      return "bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300";
  }
}

function SalesBookPage() {
  const qc = useQueryClient();
  const { data: jobs = [], isLoading: jobsLoading } = jobsApi.useList();
  const { data: activeInvoices = [], isLoading: invLoading } = invoicesApi.useList();
  const { data: allInvoices = [] } = invoicesApi.useAllList();
  const { data: payments = [], isLoading: payLoading } = paymentsApi.useList();
  const { data: customers = [], isLoading: custLoading } = customersApi.useList();
  const { data: shopProfile } = useShopProfile();

  const createInvoice = invoicesApi.useCreate();
  const updateJob = jobsApi.useUpdate();

  const currentYM = getCurrentBusinessYearMonth();

  // Selector state (pending choices before clicking Generate Report)
  const [pickerMonth, setPickerMonth] = useState<number>(currentYM.month);
  const [pickerYear, setPickerYear] = useState<number>(currentYM.year);

  // Active report period (updated when Generate Report is clicked)
  const [reportMonth, setReportMonth] = useState<number>(currentYM.month);
  const [reportYear, setReportYear] = useState<number>(currentYM.year);
  const [reportGeneratedAt, setReportGeneratedAt] = useState<Date>(() => new Date());

  // Busy states
  const [compilingInvoices, setCompilingInvoices] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [exportStage, setExportStage] = useState("");

  const isLoading = jobsLoading || invLoading || payLoading || custLoading;

  const availableYears = useMemo(() => {
    const allDates = [
      ...jobs.map((j) => getJobCreatedDate(j)),
      ...jobs.map((j) => getJobCompletedDate(j)),
      ...activeInvoices.map((i) => i.invoiceDate),
      ...payments.map((p) => p.date),
    ];
    return getAvailableYears(allDates);
  }, [jobs, activeInvoices, payments]);

  // Consistent report snapshot for the active (reportYear, reportMonth)
  const snapshot = useMemo(
    () =>
      buildSalesBookSnapshot({
        year: reportYear,
        month: reportMonth,
        jobs,
        invoices: activeInvoices,
        payments,
        customers,
        now: reportGeneratedAt,
      }),
    [reportYear, reportMonth, jobs, activeInvoices, payments, customers, reportGeneratedAt],
  );

  const periodDirty = pickerMonth !== reportMonth || pickerYear !== reportYear;
  const monthBounds = getMonthDateBounds(reportYear, reportMonth);

  const handleGenerateReport = () => {
    setReportMonth(pickerMonth);
    setReportYear(pickerYear);
    setReportGeneratedAt(new Date());
    toast.success(`Sales Book generated for ${formatMonthYearLabel(pickerYear, pickerMonth)}`);
  };

  /**
   * Generates real persisted GST invoices for any completed orders in the active month
   * that do not yet have an active invoice. Never modifies or duplicates existing invoices.
   * Returns the updated jobs & invoices arrays so callers (like Export PDF) immediately
   * render from a 100% consistent snapshot without waiting for background refetches.
   */
  const ensureCompletedOrdersInvoiced = async (
    targetMonth: number,
    targetYear: number,
  ): Promise<{ nextJobs: Job[]; nextInvoices: Invoice[]; createdCount: number }> => {
    const currentSnap = buildSalesBookSnapshot({
      year: targetYear,
      month: targetMonth,
      jobs,
      invoices: activeInvoices,
      payments,
      customers,
      now: new Date(),
    });

    if (currentSnap.ordersCompletedMissingInvoice.length === 0) {
      return { nextJobs: jobs, nextInvoices: activeInvoices, createdCount: 0 };
    }

    const shop = { ...EMPTY_PROFILE, ...(shopProfile || {}) };
    const custMap = new Map(customers.map((c) => [c.id, c]));

    // Track all existing invoice numbers (including soft-deleted) so numbering never collides
    const usedInvoiceNos = allInvoices.map((i) => i.invoiceNo);
    const createdInvoices: Invoice[] = [];
    const jobToNewInvoiceId = new Map<string, string>();

    for (const row of currentSnap.ordersCompletedMissingInvoice) {
      const payload = buildInvoicePayloadForCompletedJob({
        job: row.job,
        customer: custMap.get(row.job.customerId) ?? null,
        shopProfile: shop,
        existingInvoiceNos: usedInvoiceNos,
        payments,
        billingMonthKey: currentSnap.billingMonthKey,
      });

      const newId = await createInvoice.mutateAsync(payload);
      await updateJob.mutateAsync({
        id: row.job.id,
        data: { invoiceId: newId },
      });

      usedInvoiceNos.push(payload.invoiceNo);
      createdInvoices.push({ id: newId, ...payload });
      jobToNewInvoiceId.set(row.job.id, newId);
    }

    await qc.invalidateQueries({ queryKey: ["invoices"] });
    await qc.invalidateQueries({ queryKey: ["jobs"] });

    const nextJobs = jobs.map((j) =>
      jobToNewInvoiceId.has(j.id) ? { ...j, invoiceId: jobToNewInvoiceId.get(j.id) ?? null } : j,
    );
    const nextInvoices = [...activeInvoices, ...createdInvoices];

    return { nextJobs, nextInvoices, createdCount: createdInvoices.length };
  };

  const handleCompileMissingInvoices = async () => {
    if (snapshot.ordersCompletedMissingInvoice.length === 0) return;
    setCompilingInvoices(true);
    try {
      const { createdCount } = await ensureCompletedOrdersInvoiced(reportMonth, reportYear);
      setReportGeneratedAt(new Date());
      toast.success(
        `Generated ${createdCount} GST invoice${createdCount === 1 ? "" : "s"} for completed orders in ${snapshot.monthLabel}.`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to generate missing invoices");
    } finally {
      setCompilingInvoices(false);
    }
  };

  const handleExportPdf = async () => {
    setExportingPdf(true);
    try {
      // If user changed dropdowns before clicking Export PDF, align report to chosen month/year
      const targetMonth = pickerMonth;
      const targetYear = pickerYear;
      if (targetMonth !== reportMonth || targetYear !== reportYear) {
        setReportMonth(targetMonth);
        setReportYear(targetYear);
      }

      const preSnap = buildSalesBookSnapshot({
        year: targetYear,
        month: targetMonth,
        jobs,
        invoices: activeInvoices,
        payments,
        customers,
        now: new Date(),
      });

      let finalJobs = jobs;
      let finalInvoices = activeInvoices;

      if (preSnap.ordersCompletedMissingInvoice.length > 0) {
        setExportStage(
          `Generating ${preSnap.ordersCompletedMissingInvoice.length} missing invoice(s)…`,
        );
        const compiled = await ensureCompletedOrdersInvoiced(targetMonth, targetYear);
        finalJobs = compiled.nextJobs;
        finalInvoices = compiled.nextInvoices;
        if (compiled.createdCount > 0) {
          toast.info(
            `Compiled ${compiled.createdCount} missing GST invoice${compiled.createdCount === 1 ? "" : "s"} for ${preSnap.monthLabel}`,
          );
        }
      }

      setExportStage("Building consolidated Sales Book PDF…");
      const now = new Date();
      setReportGeneratedAt(now);
      const exportSnapshot = buildSalesBookSnapshot({
        year: targetYear,
        month: targetMonth,
        jobs: finalJobs,
        invoices: finalInvoices,
        payments,
        customers,
        now,
      });

      downloadSalesBookPdf(exportSnapshot, shopProfile);
      toast.success(`Downloaded Monthly Sales Book PDF for ${exportSnapshot.monthLabel}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to generate Monthly Sales Book PDF");
    } finally {
      setExportingPdf(false);
      setExportStage("");
    }
  };

  const renderEmptyRow = (message: string) => (
    <div className="rounded-xl border border-dashed bg-muted/15 p-8 text-center text-sm text-muted-foreground">
      {message}
    </div>
  );

  const renderJobMobileCard = (row: SalesBookJobRow, mode: "created" | "completed") => (
    <div key={row.job.id} className="rounded-lg border bg-card p-3 space-y-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono font-bold text-sm text-foreground">{row.jobNo}</span>
        <div className="flex items-center gap-1.5">
          <span
            className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusBadgeClass(row.orderStatus)}`}
          >
            {row.orderStatus}
          </span>
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${paymentBadgeClass(row.paymentStatus)}`}
          >
            {row.paymentStatus}
          </span>
        </div>
      </div>
      <div>
        <p className="font-semibold text-foreground">{row.customerName}</p>
        <p className="text-muted-foreground line-clamp-2 mt-0.5">{row.description}</p>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2 font-mono">
        <span className="text-muted-foreground">
          {mode === "completed"
            ? `Created ${formatDate(row.createdDate)} · Done ${formatDate(row.completedDate)}`
            : `Created ${formatDate(row.createdDate)}${row.completedDate ? ` · Done ${formatDate(row.completedDate)}` : ""}`}
        </span>
        <span className="font-bold text-foreground">₹{formatINR(row.orderValue)}</span>
      </div>
      {mode === "completed" && (
        <div className="flex items-center justify-between text-[11px] pt-0.5">
          <span className="text-muted-foreground">Invoice:</span>
          {row.invoice ? (
            <Link
              to="/invoices/$id"
              params={{ id: row.invoice.id }}
              className="font-mono font-semibold text-primary hover:underline"
            >
              {row.invoiceNo}
            </Link>
          ) : (
            <span className="font-medium text-amber-700 dark:text-amber-400">
              Pending compilation
            </span>
          )}
        </div>
      )}
    </div>
  );

  return (
    <AppShell
      title="Monthly Sales Book"
      actions={
        <Button
          size="sm"
          disabled={exportingPdf || isLoading}
          onClick={handleExportPdf}
          className="gap-1.5 bg-amber-700 hover:bg-amber-800 text-white font-semibold shadow-xs"
        >
          {exportingPdf ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Download className="h-4 w-4" />
          )}
          <span>{exportingPdf ? exportStage || "Exporting…" : "Export PDF"}</span>
        </Button>
      }
    >
      {/* Top Control Panel: Month / Year Selection, Generate Report, Export PDF */}
      <section className="rounded-xl border bg-card p-4 shadow-xs space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <BookOpen className="h-4 w-4 text-amber-700 dark:text-amber-400" />
              <h2 className="font-display text-base sm:text-lg font-bold text-foreground">
                Monthly Accounting &amp; Sales Book
              </h2>
            </div>
            <p className="text-xs text-muted-foreground">
              Consolidated register of jobs created, orders completed, and compiled GST tax invoices
              for any calendar month.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5">
              <Calendar className="h-4 w-4 text-muted-foreground hidden sm:inline" />
              <select
                aria-label="Sales Book month"
                className="h-9 rounded-md border border-input bg-background px-2.5 text-xs sm:text-sm font-medium text-foreground"
                value={pickerMonth}
                onChange={(e) => setPickerMonth(Number(e.target.value))}
              >
                {MONTH_NAMES.map((name, idx) => (
                  <option key={name} value={idx + 1}>
                    {name}
                  </option>
                ))}
              </select>

              <select
                aria-label="Sales Book year"
                className="h-9 rounded-md border border-input bg-background px-2.5 text-xs sm:text-sm font-mono font-medium text-foreground"
                value={pickerYear}
                onChange={(e) => setPickerYear(Number(e.target.value))}
              >
                {availableYears.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </div>

            <Button
              type="button"
              size="sm"
              variant={periodDirty ? "default" : "outline"}
              onClick={handleGenerateReport}
              disabled={isLoading}
              className={`h-9 gap-1.5 text-xs font-semibold ${
                periodDirty ? "bg-amber-700 hover:bg-amber-800 text-white" : ""
              }`}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Generate Report</span>
            </Button>

            <Button
              type="button"
              size="sm"
              disabled={exportingPdf || isLoading}
              onClick={handleExportPdf}
              className="h-9 gap-1.5 text-xs font-semibold bg-stone-900 hover:bg-stone-800 text-white dark:bg-amber-600 dark:hover:bg-amber-700"
            >
              {exportingPdf ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              <span>{exportingPdf ? "Exporting…" : "Export PDF"}</span>
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2.5 text-[11px] text-muted-foreground">
          <span>
            Active Report Period: <strong className="text-foreground">{snapshot.monthLabel}</strong>{" "}
            ({formatDate(monthBounds.start)} – {formatDate(monthBounds.end)})
          </span>
          <span className="font-mono">
            Snapshot: {formatDate(snapshot.generatedDateISO)}
            {periodDirty && (
              <span className="ml-2 text-amber-700 dark:text-amber-400 font-sans font-semibold">
                · Click &ldquo;Generate Report&rdquo; to apply selection
              </span>
            )}
          </span>
        </div>
      </section>

      {isLoading ? (
        <div className="py-16 text-center text-sm text-muted-foreground">
          <div className="inline-block h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent mb-2" />
          <p>Loading business records for {snapshot.monthLabel}…</p>
        </div>
      ) : (
        <div className="mt-5 space-y-6">
          {/* Audit Notice: Historical Completed Jobs Without Completion Date */}
          {snapshot.untrackedCompletedJobs.length > 0 && (
            <div className="flex items-start gap-3 rounded-xl border border-amber-300/80 bg-amber-50/70 dark:bg-amber-950/30 dark:border-amber-800 p-3.5 text-xs">
              <AlertTriangle className="h-4 w-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <p className="font-semibold text-amber-950 dark:text-amber-200">
                  {snapshot.untrackedCompletedJobs.length} historical Completed / Delivered order
                  {snapshot.untrackedCompletedJobs.length === 1 ? "" : "s"} missing a recorded
                  completion date
                </p>
                <p className="text-amber-900/80 dark:text-amber-300/80">
                  To preserve accounting accuracy, this report filters Completed Orders strictly by
                  stored completion date and never guesses missing dates. You can edit any older
                  order on the{" "}
                  <Link to="/jobs" className="underline font-semibold">
                    Jobs page
                  </Link>{" "}
                  to record its completion date.
                </p>
              </div>
            </div>
          )}

          {/* Monthly Business Summary KPI Grid */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm sm:text-base font-bold uppercase tracking-wide text-foreground">
                Monthly Business Summary · {snapshot.monthLabel}
              </h3>
            </div>

            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <div className="rounded-xl border bg-card p-3.5 shadow-2xs">
                <div className="flex items-center justify-between text-muted-foreground">
                  <span className="text-[11px] font-semibold uppercase tracking-wider">
                    Jobs Created
                  </span>
                  <FileText className="h-3.5 w-3.5 text-amber-600" />
                </div>
                <p className="mt-1.5 font-display text-2xl font-bold font-mono tnum text-foreground">
                  {snapshot.summary.totalJobsCreated}
                </p>
                <p className="mt-0.5 text-[11px] text-muted-foreground font-mono">
                  Value: ₹{formatINR(snapshot.summary.totalJobsCreatedValue)}
                </p>
              </div>

              <div className="rounded-xl border bg-card p-3.5 shadow-2xs">
                <div className="flex items-center justify-between text-muted-foreground">
                  <span className="text-[11px] font-semibold uppercase tracking-wider">
                    Orders Completed
                  </span>
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                </div>
                <p className="mt-1.5 font-display text-2xl font-bold font-mono tnum text-emerald-700 dark:text-emerald-400">
                  {snapshot.summary.totalOrdersCompleted}
                </p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  By actual completion date
                </p>
              </div>

              <div className="rounded-xl border bg-card p-3.5 shadow-2xs">
                <div className="flex items-center justify-between text-muted-foreground">
                  <span className="text-[11px] font-semibold uppercase tracking-wider">
                    Orders Pending
                  </span>
                  <Clock className="h-3.5 w-3.5 text-blue-600" />
                </div>
                <p className="mt-1.5 font-display text-2xl font-bold font-mono tnum text-blue-700 dark:text-blue-400">
                  {snapshot.summary.totalOrdersPending}
                </p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  Created in month · not yet done
                </p>
              </div>

              <div className="rounded-xl border bg-card p-3.5 shadow-2xs">
                <div className="flex items-center justify-between text-muted-foreground">
                  <span className="text-[11px] font-semibold uppercase tracking-wider">
                    Completed Sales Value
                  </span>
                  <IndianRupee className="h-3.5 w-3.5 text-amber-600" />
                </div>
                <p className="mt-1.5 font-display text-xl sm:text-2xl font-bold font-mono tnum text-foreground">
                  ₹{formatINR(snapshot.summary.totalCompletedSalesValue)}
                </p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">Order subtotal (pre-GST)</p>
              </div>

              <div className="rounded-xl border bg-card p-3.5 shadow-2xs">
                <div className="flex items-center justify-between text-muted-foreground">
                  <span className="text-[11px] font-semibold uppercase tracking-wider">
                    Total Invoiced
                  </span>
                  <FileCheck2 className="h-3.5 w-3.5 text-indigo-600" />
                </div>
                <p className="mt-1.5 font-display text-xl sm:text-2xl font-bold font-mono tnum text-foreground">
                  ₹{formatINR(snapshot.summary.totalInvoicedAmount)}
                </p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  {snapshot.compiledInvoices.length} compiled GST invoice
                  {snapshot.compiledInvoices.length === 1 ? "" : "s"}
                </p>
              </div>

              <div className="rounded-xl border bg-card p-3.5 shadow-2xs">
                <div className="flex items-center justify-between text-muted-foreground">
                  <span className="text-[11px] font-semibold uppercase tracking-wider">
                    Amount Collected
                  </span>
                  <Wallet className="h-3.5 w-3.5 text-emerald-600" />
                </div>
                <p className="mt-1.5 font-display text-xl sm:text-2xl font-bold font-mono tnum text-emerald-700 dark:text-emerald-400">
                  ₹{formatINR(snapshot.summary.totalCollectedAmount)}
                </p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  Against completed orders &amp; invoices
                </p>
              </div>

              <div className="rounded-xl border bg-card p-3.5 shadow-2xs">
                <div className="flex items-center justify-between text-muted-foreground">
                  <span className="text-[11px] font-semibold uppercase tracking-wider">
                    Outstanding Amount
                  </span>
                  <AlertTriangle className="h-3.5 w-3.5 text-rose-600" />
                </div>
                <p
                  className={`mt-1.5 font-display text-xl sm:text-2xl font-bold font-mono tnum ${
                    snapshot.summary.totalOutstandingAmount > 0
                      ? "text-rose-700 dark:text-rose-400"
                      : "text-emerald-700 dark:text-emerald-400"
                  }`}
                >
                  ₹{formatINR(snapshot.summary.totalOutstandingAmount)}
                </p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  Pending balance receivable
                </p>
              </div>

              <div className="rounded-xl border bg-card p-3.5 shadow-2xs">
                <div className="flex items-center justify-between text-muted-foreground">
                  <span className="text-[11px] font-semibold uppercase tracking-wider">
                    Month Cashflow In
                  </span>
                  <Wallet className="h-3.5 w-3.5 text-teal-600" />
                </div>
                <p className="mt-1.5 font-display text-xl sm:text-2xl font-bold font-mono tnum text-foreground">
                  ₹{formatINR(snapshot.summary.monthPaymentsCollected)}
                </p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  All receipts dated in {snapshot.monthLabel}
                </p>
              </div>
            </div>
          </section>

          {/* Monthly Invoice Compilation Callout (when any completed order lacks an invoice) */}
          {snapshot.ordersCompletedMissingInvoice.length > 0 && (
            <section className="rounded-xl border border-amber-300 bg-amber-50/70 dark:bg-amber-950/30 dark:border-amber-800 p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1 max-w-2xl">
                <div className="flex items-center gap-2 text-amber-950 dark:text-amber-200 font-semibold text-sm">
                  <FilePlus2 className="h-4 w-4 text-amber-700 dark:text-amber-400 shrink-0" />
                  <span>
                    {snapshot.ordersCompletedMissingInvoice.length} completed order
                    {snapshot.ordersCompletedMissingInvoice.length === 1 ? "" : "s"} in{" "}
                    {snapshot.monthLabel} do not have a GST invoice yet
                  </span>
                </div>
                <p className="text-xs text-amber-900/80 dark:text-amber-300/80">
                  Orders:{" "}
                  <span className="font-mono font-semibold">
                    {snapshot.ordersCompletedMissingInvoice.map((r) => r.jobNo).join(", ")}
                  </span>
                  . Generate them now using the shop&apos;s standard GST numbering rules, or click{" "}
                  <strong>Export PDF</strong> to automatically compile them into the Monthly Sales
                  Book. Existing invoices are never altered or duplicated.
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                disabled={compilingInvoices || exportingPdf}
                onClick={handleCompileMissingInvoices}
                className="gap-1.5 bg-amber-700 hover:bg-amber-800 text-white font-semibold shrink-0"
              >
                {compilingInvoices ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <FilePlus2 className="h-4 w-4" />
                )}
                <span>
                  {compilingInvoices
                    ? "Generating Invoices…"
                    : `Generate ${snapshot.ordersCompletedMissingInvoice.length} Missing Invoice${snapshot.ordersCompletedMissingInvoice.length === 1 ? "" : "s"}`}
                </span>
              </Button>
            </section>
          )}

          {/* Section: Jobs Created During the Selected Month */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h3 className="font-display text-base font-bold text-foreground">
                  Jobs Created During {snapshot.monthLabel} ({snapshot.jobsCreated.length})
                </h3>
                <p className="text-xs text-muted-foreground">
                  Every job work order created in this month, regardless of current completion
                  status.
                </p>
              </div>
              <span className="text-xs font-mono font-semibold text-foreground">
                Combined Value: ₹{formatINR(snapshot.summary.totalJobsCreatedValue)}
              </span>
            </div>

            {snapshot.jobsCreated.length === 0 ? (
              renderEmptyRow(`No job work orders were created during ${snapshot.monthLabel}.`)
            ) : (
              <>
                <div className="space-y-2.5 md:hidden">
                  {snapshot.jobsCreated.map((row) => renderJobMobileCard(row, "created"))}
                </div>

                <div className="hidden md:block rounded-xl border bg-card overflow-x-auto shadow-2xs">
                  <table className="w-full text-xs">
                    <thead className="border-b bg-muted/50 text-left text-[11px] uppercase tracking-wider text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2.5 font-semibold">Job No</th>
                        <th className="px-3 py-2.5 font-semibold">Customer</th>
                        <th className="px-3 py-2.5 font-semibold">Created Date</th>
                        <th className="px-3 py-2.5 font-semibold">Description</th>
                        <th className="px-3 py-2.5 font-semibold text-right">Order Value</th>
                        <th className="px-3 py-2.5 font-semibold">Order Status</th>
                        <th className="px-3 py-2.5 font-semibold">Payment</th>
                        <th className="px-3 py-2.5 font-semibold">Completion Date</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {snapshot.jobsCreated.map((row) => (
                        <tr key={row.job.id} className="hover:bg-muted/30">
                          <td className="px-3 py-2.5 font-mono font-semibold whitespace-nowrap">
                            {row.jobNo}
                          </td>
                          <td className="px-3 py-2.5 font-medium text-foreground">
                            {row.customerName}
                          </td>
                          <td className="px-3 py-2.5 font-mono whitespace-nowrap text-muted-foreground">
                            {formatDate(row.createdDate)}
                          </td>
                          <td className="px-3 py-2.5 max-w-[260px] truncate text-muted-foreground">
                            {row.description}
                          </td>
                          <td className="px-3 py-2.5 font-mono font-semibold text-right whitespace-nowrap">
                            ₹{formatINR(row.orderValue)}
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            <span
                              className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusBadgeClass(row.orderStatus)}`}
                            >
                              {row.orderStatus}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            <span
                              className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ${paymentBadgeClass(row.paymentStatus)}`}
                            >
                              {row.paymentStatus}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 font-mono whitespace-nowrap text-muted-foreground">
                            {row.completedDate ? formatDate(row.completedDate) : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot className="border-t bg-muted/40 font-semibold">
                      <tr>
                        <td colSpan={4} className="px-3 py-2.5 text-right">
                          Total ({snapshot.jobsCreated.length} job order
                          {snapshot.jobsCreated.length === 1 ? "" : "s"})
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono">
                          ₹{formatINR(snapshot.summary.totalJobsCreatedValue)}
                        </td>
                        <td colSpan={3} />
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </>
            )}
          </section>

          {/* Section: Orders Completed During the Selected Month */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h3 className="font-display text-base font-bold text-foreground">
                  Orders Completed During {snapshot.monthLabel} ({snapshot.ordersCompleted.length})
                </h3>
                <p className="text-xs text-muted-foreground">
                  Filtered strictly by actual completion date — includes earlier-month orders
                  completed in {snapshot.monthLabel}, and excludes orders completed in other months.
                </p>
              </div>
              <span className="text-xs font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                Completed Value: ₹{formatINR(snapshot.summary.totalCompletedSalesValue)}
              </span>
            </div>

            {snapshot.ordersCompleted.length === 0 ? (
              renderEmptyRow(`No orders were completed during ${snapshot.monthLabel}.`)
            ) : (
              <>
                <div className="space-y-2.5 md:hidden">
                  {snapshot.ordersCompleted.map((row) => renderJobMobileCard(row, "completed"))}
                </div>

                <div className="hidden md:block rounded-xl border bg-card overflow-x-auto shadow-2xs">
                  <table className="w-full text-xs">
                    <thead className="border-b bg-amber-50/60 dark:bg-amber-950/20 text-left text-[11px] uppercase tracking-wider text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2.5 font-semibold">Job No</th>
                        <th className="px-3 py-2.5 font-semibold">Customer</th>
                        <th className="px-3 py-2.5 font-semibold">Created</th>
                        <th className="px-3 py-2.5 font-semibold">Completed</th>
                        <th className="px-3 py-2.5 font-semibold">Description</th>
                        <th className="px-3 py-2.5 font-semibold text-right">Final Value</th>
                        <th className="px-3 py-2.5 font-semibold">Invoice No</th>
                        <th className="px-3 py-2.5 font-semibold">Payment</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {snapshot.ordersCompleted.map((row) => (
                        <tr key={row.job.id} className="hover:bg-muted/30">
                          <td className="px-3 py-2.5 font-mono font-semibold whitespace-nowrap">
                            {row.jobNo}
                          </td>
                          <td className="px-3 py-2.5 font-medium text-foreground">
                            {row.customerName}
                          </td>
                          <td className="px-3 py-2.5 font-mono whitespace-nowrap text-muted-foreground">
                            {formatDate(row.createdDate)}
                          </td>
                          <td className="px-3 py-2.5 font-mono font-semibold whitespace-nowrap text-emerald-700 dark:text-emerald-400">
                            {formatDate(row.completedDate)}
                          </td>
                          <td className="px-3 py-2.5 max-w-[240px] truncate text-muted-foreground">
                            {row.description}
                          </td>
                          <td className="px-3 py-2.5 font-mono font-semibold text-right whitespace-nowrap">
                            ₹{formatINR(row.orderValue)}
                          </td>
                          <td className="px-3 py-2.5 font-mono whitespace-nowrap">
                            {row.invoice ? (
                              <Link
                                to="/invoices/$id"
                                params={{ id: row.invoice.id }}
                                className="font-semibold text-primary hover:underline"
                              >
                                {row.invoiceNo}
                              </Link>
                            ) : (
                              <span className="text-amber-700 dark:text-amber-400 font-sans text-[11px] font-medium">
                                Not generated
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            <span
                              className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ${paymentBadgeClass(row.paymentStatus)}`}
                            >
                              {row.paymentStatus}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot className="border-t bg-amber-50/60 dark:bg-amber-950/20 font-semibold">
                      <tr>
                        <td colSpan={5} className="px-3 py-2.5 text-right">
                          Total Completed ({snapshot.ordersCompleted.length} order
                          {snapshot.ordersCompleted.length === 1 ? "" : "s"})
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono">
                          ₹{formatINR(snapshot.summary.totalCompletedSalesValue)}
                        </td>
                        <td colSpan={2} />
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </>
            )}
          </section>

          {/* Section: Compiled Invoice Register */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h3 className="font-display text-base font-bold text-foreground">
                  Compiled Invoice Register ({snapshot.compiledInvoices.length})
                </h3>
                <p className="text-xs text-muted-foreground">
                  GST tax invoices linked to orders completed in {snapshot.monthLabel}. Every
                  invoice listed here is appended in full to the exported Sales Book PDF.
                </p>
              </div>
              <span className="text-xs font-mono font-semibold text-foreground">
                Total Invoiced: ₹{formatINR(snapshot.summary.totalInvoicedAmount)}
              </span>
            </div>

            {snapshot.compiledInvoices.length === 0 ? (
              renderEmptyRow(
                snapshot.ordersCompletedMissingInvoice.length > 0
                  ? `No invoices compiled yet. Click "Generate Missing Invoices" or "Export PDF" to compile GST invoices for the ${snapshot.ordersCompletedMissingInvoice.length} completed order(s).`
                  : `No GST invoices correspond to completed orders in ${snapshot.monthLabel}.`,
              )
            ) : (
              <div className="rounded-xl border bg-card overflow-x-auto shadow-2xs">
                <table className="w-full text-xs">
                  <thead className="border-b bg-muted/50 text-left text-[11px] uppercase tracking-wider text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2.5 font-semibold">Invoice No</th>
                      <th className="px-3 py-2.5 font-semibold">Customer Name</th>
                      <th className="px-3 py-2.5 font-semibold">Related Job(s)</th>
                      <th className="px-3 py-2.5 font-semibold">Invoice Date</th>
                      <th className="px-3 py-2.5 font-semibold text-right">Invoice Value</th>
                      <th className="px-3 py-2.5 font-semibold">Payment Status</th>
                      <th className="px-3 py-2.5 font-semibold text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {snapshot.compiledInvoices.map((row) => (
                      <tr key={row.invoice.id} className="hover:bg-muted/30">
                        <td className="px-3 py-2.5 font-mono font-semibold whitespace-nowrap">
                          <Link
                            to="/invoices/$id"
                            params={{ id: row.invoice.id }}
                            className="text-primary hover:underline"
                          >
                            {row.invoice.invoiceNo}
                          </Link>
                        </td>
                        <td className="px-3 py-2.5 font-medium text-foreground">
                          {row.customerName}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-muted-foreground">
                          {row.relatedJobNos.join(", ") || "—"}
                        </td>
                        <td className="px-3 py-2.5 font-mono whitespace-nowrap text-muted-foreground">
                          {formatDate(row.invoiceDate)}
                        </td>
                        <td className="px-3 py-2.5 font-mono font-semibold text-right whitespace-nowrap">
                          ₹{formatINR(row.invoiceValue)}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span
                            className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ${paymentBadgeClass(row.paymentStatus)}`}
                          >
                            {row.paymentStatus}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-xs gap-1"
                            onClick={() =>
                              downloadInvoicePdf(
                                row.invoice,
                                { ...EMPTY_PROFILE, ...(shopProfile || {}) },
                                row.customer,
                              )
                            }
                          >
                            <Download className="h-3 w-3" />
                            <span>PDF</span>
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="border-t bg-muted/40 font-semibold">
                    <tr>
                      <td colSpan={4} className="px-3 py-2.5 text-right">
                        Total ({snapshot.compiledInvoices.length} invoice
                        {snapshot.compiledInvoices.length === 1 ? "" : "s"})
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono">
                        ₹{formatINR(snapshot.summary.totalInvoicedAmount)}
                      </td>
                      <td colSpan={2} />
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </AppShell>
  );
}
