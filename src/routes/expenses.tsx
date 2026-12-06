import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Edit,
  Plus,
  Receipt,
  Search,
  Trash2,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { AppShell } from "@/components/app-shell";
import { ExpenseDialog, type ExpenseInput } from "@/components/expense-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { expensesApi, paymentsApi } from "@/lib/db";
import {
  formatDate,
  formatINR,
  formatMonthYearLabel,
  getAvailableYears,
  getCurrentBusinessYearMonth,
  isDateInMonth,
  MONTH_NAMES,
  normalizeISODate,
  round2,
  shiftYearMonth,
} from "@/lib/invoice-calc";
import { pageMeta } from "@/lib/page-meta";
import { EXPENSE_CATEGORIES, type Expense } from "@/lib/types";

export const Route = createFileRoute("/expenses")({
  head: () =>
    pageMeta(
      "Expenses & Monthly P&L",
      "Shop fabrication expenses, category breakdown, and monthly profit and loss reconciliation.",
    ),
  component: ExpensesPage,
});

function getExpenseRecordDate(expense: Pick<Expense, "date" | "createdAt">): string {
  return normalizeISODate(expense.date) || normalizeISODate(expense.createdAt);
}

function ExpensesPage() {
  const qc = useQueryClient();
  const currentYM = getCurrentBusinessYearMonth();

  // Pure integer year/month state (1-based month: 1..12) — never uses local Date.toISOString()
  const [selectedYear, setSelectedYear] = useState<number>(currentYM.year);
  const [selectedMonth, setSelectedMonth] = useState<number>(currentYM.month);
  const [categoryFilter, setCategoryFilter] = useState<string>("All");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [editingExpense, setEditingExpense] = useState<Expense | null>(null);
  const [expenseToDelete, setExpenseToDelete] = useState<Expense | null>(null);

  const expensesQuery = expensesApi.useList();
  const paymentsQuery = paymentsApi.useList();

  const createExpense = expensesApi.useCreate();
  const updateExpense = expensesApi.useUpdate();
  const removeExpense = expensesApi.useRemove();

  const rawExpenses = expensesQuery.data;
  const rawPayments = paymentsQuery.data;
  const expenses = useMemo(() => rawExpenses ?? [], [rawExpenses]);
  const payments = useMemo(() => rawPayments ?? [], [rawPayments]);

  const availableYears = useMemo(() => {
    const allDates = [
      ...expenses.map((e) => getExpenseRecordDate(e)),
      ...payments.map((p) => normalizeISODate(p.date)),
    ];
    return getAvailableYears(allDates);
  }, [expenses, payments]);

  const prevYM = shiftYearMonth(selectedYear, selectedMonth, -1);
  const nextYM = shiftYearMonth(selectedYear, selectedMonth, 1);
  const selectedMonthLabel = formatMonthYearLabel(selectedYear, selectedMonth);
  const prevMonthLabel = formatMonthYearLabel(prevYM.year, prevYM.month);

  // 1. Selected Month Financials (strictly using [monthStart, nextMonthStart) half-open bounds)
  const monthExpenses = useMemo(() => {
    return expenses
      .filter((e) => isDateInMonth(getExpenseRecordDate(e), selectedYear, selectedMonth))
      .sort((a, b) => getExpenseRecordDate(b).localeCompare(getExpenseRecordDate(a)));
  }, [expenses, selectedYear, selectedMonth]);

  const totalExpenses = useMemo(() => {
    return round2(monthExpenses.reduce((s, e) => s + (Number(e.amount) || 0), 0));
  }, [monthExpenses]);

  // Income for this month = payments collected in this calendar month
  const monthPayments = useMemo(() => {
    return payments.filter((p) => isDateInMonth(p.date, selectedYear, selectedMonth));
  }, [payments, selectedYear, selectedMonth]);

  const totalIncome = useMemo(() => {
    return round2(monthPayments.reduce((s, p) => s + (Number(p.amount) || 0), 0));
  }, [monthPayments]);

  const netProfit = round2(totalIncome - totalExpenses);
  const isProfit = netProfit >= 0;

  // 2. Previous Month Comparison (exact prior calendar month via integer arithmetic)
  const prevMonthExpenses = useMemo(() => {
    return round2(
      expenses
        .filter((e) => isDateInMonth(getExpenseRecordDate(e), prevYM.year, prevYM.month))
        .reduce((s, e) => s + (Number(e.amount) || 0), 0),
    );
  }, [expenses, prevYM.year, prevYM.month]);

  const prevMonthIncome = useMemo(() => {
    return round2(
      payments
        .filter((p) => isDateInMonth(p.date, prevYM.year, prevYM.month))
        .reduce((s, p) => s + (Number(p.amount) || 0), 0),
    );
  }, [payments, prevYM.year, prevYM.month]);

  const prevNetProfit = round2(prevMonthIncome - prevMonthExpenses);
  const profitDelta = round2(netProfit - prevNetProfit);

  // Category breakdown calculated strictly from monthExpenses
  const categoryTotals = useMemo(() => {
    const map = new Map<string, number>();
    monthExpenses.forEach((e) => {
      const cat = (e.category || "Other").trim() || "Other";
      map.set(cat, round2((map.get(cat) || 0) + (Number(e.amount) || 0)));
    });
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [monthExpenses]);

  // Dynamic category filter pills (standard categories + any custom categories present in month)
  const categoryFilterOptions = useMemo(() => {
    const seen = new Set<string>(["All", ...EXPENSE_CATEGORIES]);
    monthExpenses.forEach((e) => {
      const cat = (e.category || "Other").trim();
      if (cat) seen.add(cat);
    });
    return Array.from(seen);
  }, [monthExpenses]);

  // Filtered expenses list (strictly derived from monthExpenses)
  const filteredExpenses = useMemo(() => {
    return monthExpenses.filter((e) => {
      const cat = (e.category || "Other").trim();
      if (categoryFilter !== "All" && cat !== categoryFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const note = (e.notes || "").toLowerCase();
        if (!cat.toLowerCase().includes(q) && !note.includes(q)) return false;
      }
      return true;
    });
  }, [monthExpenses, categoryFilter, searchQuery]);

  const filteredExpensesTotal = useMemo(() => {
    return round2(filteredExpenses.reduce((s, e) => s + (Number(e.amount) || 0), 0));
  }, [filteredExpenses]);

  // Handlers
  const handleCreate = async (data: ExpenseInput) => {
    await createExpense.mutateAsync(data);
    await qc.invalidateQueries({ queryKey: ["expenses"] });

    // Switch to the recorded expense's month if different so it is immediately visible
    const savedDate = normalizeISODate(data.date);
    if (savedDate) {
      const [yStr, mStr] = savedDate.split("-");
      const y = Number(yStr);
      const m = Number(mStr);
      if (y && m && (y !== selectedYear || m !== selectedMonth)) {
        setSelectedYear(y);
        setSelectedMonth(m);
        setCategoryFilter("All");
        setSearchQuery("");
      }
    }
    toast.success("Expense recorded successfully");
  };

  const handleUpdate = async (data: ExpenseInput) => {
    if (!editingExpense) return;
    await updateExpense.mutateAsync({ id: editingExpense.id, data });
    await qc.invalidateQueries({ queryKey: ["expenses"] });
    setEditingExpense(null);
    toast.success("Expense updated");
  };

  const confirmDeleteExpense = async () => {
    if (!expenseToDelete) return;
    try {
      await removeExpense.mutateAsync(expenseToDelete.id);
      await qc.invalidateQueries({ queryKey: ["expenses"] });
      toast.success("Expense deleted");
      setExpenseToDelete(null);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to delete expense");
    }
  };

  return (
    <AppShell
      title="Expenses & Monthly P&L"
      actions={
        <ExpenseDialog
          trigger={
            <Button
              size="sm"
              className="gap-1.5 font-semibold bg-amber-700 hover:bg-amber-800 text-white"
            >
              <Plus className="h-4 w-4" /> Record Expense
            </Button>
          }
          onSave={handleCreate}
        />
      }
    >
      <div className="space-y-6">
        {/* Monthly P&L Card */}
        <div className="rounded-xl border bg-card p-4 sm:p-5 shadow-xs space-y-4">
          {/* Month Selector Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3.5">
            <div>
              <div className="flex items-center gap-2">
                <span className="grid h-7 w-7 place-items-center rounded-md bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200">
                  <TrendingUp className="h-4 w-4" />
                </span>
                <h3 className="font-display font-bold text-base text-foreground">
                  Monthly Profit &amp; Loss Report
                </h3>
              </div>
              <p className="text-xs text-muted-foreground mt-0.5">
                Financial summary comparing income from client payments vs total operational
                expenses
              </p>
            </div>

            {/* Timezone-Safe Month & Year Navigation Controls */}
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                variant="outline"
                size="sm"
                className="h-8 px-2"
                onClick={() => {
                  setSelectedYear(prevYM.year);
                  setSelectedMonth(prevYM.month);
                }}
                title={`Previous Month (${prevMonthLabel})`}
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>

              <select
                aria-label="Select expense month"
                className="h-8 rounded-md border border-input bg-background px-2 text-xs sm:text-sm font-semibold text-foreground"
                value={selectedMonth}
                onChange={(e) => setSelectedMonth(Number(e.target.value))}
              >
                {MONTH_NAMES.map((name, idx) => (
                  <option key={name} value={idx + 1}>
                    {name}
                  </option>
                ))}
              </select>

              <select
                aria-label="Select expense year"
                className="h-8 rounded-md border border-input bg-background px-2 text-xs sm:text-sm font-mono font-semibold text-foreground"
                value={selectedYear}
                onChange={(e) => setSelectedYear(Number(e.target.value))}
              >
                {availableYears.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>

              <Button
                variant="outline"
                size="sm"
                className="h-8 px-2"
                onClick={() => {
                  setSelectedYear(nextYM.year);
                  setSelectedMonth(nextYM.month);
                }}
                title={`Next Month (${formatMonthYearLabel(nextYM.year, nextYM.month)})`}
              >
                <ChevronRight className="h-4 w-4" />
              </Button>

              <Button
                variant="ghost"
                size="sm"
                className="h-8 text-xs text-muted-foreground ml-1"
                onClick={() => {
                  const nowYM = getCurrentBusinessYearMonth();
                  setSelectedYear(nowYM.year);
                  setSelectedMonth(nowYM.month);
                }}
              >
                Current Month
              </Button>
            </div>
          </div>

          {/* Key P&L Summary Metrics */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {/* Total Income */}
            <div className="rounded-lg border bg-emerald-50/30 dark:bg-emerald-950/20 p-4">
              <div className="flex items-center justify-between text-muted-foreground">
                <span className="text-xs font-bold uppercase tracking-wider text-emerald-800 dark:text-emerald-300">
                  Total Income (Collected)
                </span>
                <TrendingUp className="h-4 w-4 text-emerald-600" />
              </div>
              <div className="mt-2 flex items-baseline justify-between">
                <span className="font-display text-2xl font-black font-mono text-emerald-700 dark:text-emerald-400">
                  ₹{formatINR(totalIncome)}
                </span>
              </div>
              <p className="text-[11px] text-muted-foreground mt-1">
                From {monthPayments.length} payment receipts in {selectedMonthLabel}
              </p>
            </div>

            {/* Total Expenses */}
            <div className="rounded-lg border bg-rose-50/30 dark:bg-rose-950/20 p-4">
              <div className="flex items-center justify-between text-muted-foreground">
                <span className="text-xs font-bold uppercase tracking-wider text-rose-800 dark:text-rose-300">
                  Total Expenses
                </span>
                <Receipt className="h-4 w-4 text-rose-600" />
              </div>
              <div className="mt-2 flex items-baseline justify-between">
                <span className="font-display text-2xl font-black font-mono text-rose-700 dark:text-rose-400">
                  ₹{formatINR(totalExpenses)}
                </span>
              </div>
              <p className="text-[11px] text-muted-foreground mt-1">
                From {monthExpenses.length} expense voucher{monthExpenses.length === 1 ? "" : "s"}{" "}
                in {selectedMonthLabel}
              </p>
            </div>

            {/* Net Profit / Loss */}
            <div
              className={`rounded-lg border-2 p-4 ${
                isProfit
                  ? "border-emerald-600/40 bg-emerald-50/50 dark:bg-emerald-950/30"
                  : "border-rose-600/40 bg-rose-50/50 dark:bg-rose-950/30"
              }`}
            >
              <div className="flex items-center justify-between">
                <span
                  className={`text-xs font-black uppercase tracking-wider ${
                    isProfit
                      ? "text-emerald-900 dark:text-emerald-200"
                      : "text-rose-900 dark:text-rose-200"
                  }`}
                >
                  {isProfit ? "Net Profit" : "Net Loss"}
                </span>
                {isProfit ? (
                  <TrendingUp className="h-4 w-4 text-emerald-600" />
                ) : (
                  <TrendingDown className="h-4 w-4 text-rose-600" />
                )}
              </div>
              <div className="mt-2 flex items-baseline justify-between">
                <span
                  className={`font-display text-2xl font-black font-mono ${
                    isProfit
                      ? "text-emerald-700 dark:text-emerald-400"
                      : "text-rose-700 dark:text-rose-400"
                  }`}
                >
                  {isProfit ? `₹${formatINR(netProfit)}` : `-₹${formatINR(Math.abs(netProfit))}`}
                </span>
              </div>

              {/* Month-over-Month Comparison */}
              <div className="mt-1 flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                {profitDelta >= 0 ? (
                  <span className="text-emerald-700 dark:text-emerald-400 flex items-center">
                    <ArrowUpRight className="h-3 w-3" /> +₹{formatINR(profitDelta)}
                  </span>
                ) : (
                  <span className="text-rose-700 dark:text-rose-400 flex items-center">
                    <ArrowDownRight className="h-3 w-3" /> -₹{formatINR(Math.abs(profitDelta))}
                  </span>
                )}
                <span>vs {prevMonthLabel}</span>
              </div>
            </div>
          </div>

          {/* Expense Category Breakdown Bar */}
          {categoryTotals.length > 0 && (
            <div className="pt-2 border-t space-y-2">
              <span className="text-xs font-bold text-foreground uppercase tracking-wide block">
                Expense Breakdown by Category ({selectedMonthLabel})
              </span>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                {categoryTotals.map(([cat, amt]) => {
                  const pct = totalExpenses > 0 ? Math.round((amt / totalExpenses) * 100) : 0;
                  return (
                    <div key={cat} className="rounded-md border bg-muted/20 p-2 space-y-1">
                      <div className="flex justify-between font-semibold">
                        <span className="text-foreground truncate">{cat}</span>
                        <span className="text-muted-foreground">{pct}%</span>
                      </div>
                      <div className="font-mono font-bold text-sm text-foreground">
                        ₹{formatINR(amt)}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Expenses List & Filter Area */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display font-bold text-base text-foreground">
                Expense Transactions ({filteredExpenses.length})
              </h2>
              {(categoryFilter !== "All" || searchQuery.trim()) && (
                <p className="text-xs text-muted-foreground font-mono">
                  Filtered subtotal: ₹{formatINR(filteredExpensesTotal)} of ₹
                  {formatINR(totalExpenses)}
                </p>
              )}
            </div>

            {/* Category Filter Pills */}
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              {categoryFilterOptions.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategoryFilter(cat)}
                  className={`px-3 py-1 rounded-full font-semibold border transition-all ${
                    categoryFilter === cat
                      ? "bg-amber-700 text-white border-amber-800 shadow-xs"
                      : "bg-card text-muted-foreground hover:text-foreground border-border"
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>

          {/* Search Box */}
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="pl-9 h-10 text-sm bg-card"
              placeholder="Search expenses by category or notes description…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          {/* List of Expense Records */}
          {expensesQuery.error && (
            <p role="alert" className="p-4 rounded-lg bg-destructive/10 text-destructive text-sm">
              Unable to load expenses. Please check connection.
            </p>
          )}

          {expensesQuery.isLoading ? (
            <p className="text-sm text-muted-foreground py-8 text-center">Loading expenses…</p>
          ) : filteredExpenses.length === 0 ? (
            <div className="py-12 text-muted-foreground text-center rounded-xl border border-dashed bg-muted/10 space-y-2">
              <Receipt className="h-8 w-8 mx-auto text-muted-foreground/60" />
              <p className="font-semibold text-foreground text-sm">
                No expenses recorded for {selectedMonthLabel}
                {categoryFilter !== "All" ? ` in "${categoryFilter}"` : ""}
              </p>
              <p className="text-xs">
                Click &ldquo;Record Expense&rdquo; to add material purchases, wages, rent, or
                transport.
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {filteredExpenses.map((exp) => (
                <div
                  key={exp.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-4 transition-colors hover:border-amber-600/30 shadow-2xs"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-sm text-foreground">{exp.category}</span>
                      <span className="rounded bg-muted px-2 py-0.5 text-[11px] font-mono font-medium text-muted-foreground">
                        {formatDate(getExpenseRecordDate(exp))}
                      </span>
                    </div>
                    {exp.notes && (
                      <p className="mt-1 text-xs text-muted-foreground italic max-w-lg">
                        {exp.notes}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="font-mono font-bold text-base text-rose-700 dark:text-rose-400 mr-2">
                      ₹{formatINR(exp.amount)}
                    </span>

                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 text-xs gap-1"
                      onClick={() => setEditingExpense(exp)}
                    >
                      <Edit className="h-3 w-3 text-amber-600" />
                      <span>Edit</span>
                    </Button>

                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-8 w-8 text-destructive hover:bg-destructive/10"
                      onClick={() => setExpenseToDelete(exp)}
                      title="Delete Expense"
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Edit Expense Modal */}
      {editingExpense && (
        <ExpenseDialog
          open={Boolean(editingExpense)}
          onOpenChange={(open) => {
            if (!open) setEditingExpense(null);
          }}
          initial={editingExpense}
          onSave={handleUpdate}
        />
      )}

      {/* Confirmation Dialog for Deleting Expense */}
      <AlertDialog
        open={Boolean(expenseToDelete)}
        onOpenChange={(open) => !open && setExpenseToDelete(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-destructive">
              <AlertTriangle className="h-5 w-5" />
              <span>Delete Expense Record?</span>
            </AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete this expense of{" "}
              <strong>₹{expenseToDelete ? formatINR(expenseToDelete.amount) : "0"}</strong> for{" "}
              <strong>{expenseToDelete ? expenseToDelete.category : ""}</strong>? This action cannot
              be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={confirmDeleteExpense}
            >
              Confirm Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AppShell>
  );
}
