import { jobAdvance, jobBalance } from "./db";
import {
  formatMonthYearLabel,
  getJobCompletedDate,
  getJobCreatedDate,
  isDateInMonth,
  round2,
  todayISO,
} from "./invoice-calc";
import type { Customer, Job, JobStatus, Payment } from "./types";

export type OrderPaymentStatus = "Paid" | "Partial" | "Unpaid" | "No Charge";

export interface SalesBookJobRow {
  job: Job;
  jobNo: string;
  customerName: string;
  createdDate: string;
  completedDate: string;
  description: string;
  orderValue: number;
  orderStatus: JobStatus;
  amountPaid: number;
  balanceDue: number;
  paymentStatus: OrderPaymentStatus;
}

export interface SalesBookSummary {
  totalJobsCreated: number;
  totalJobsCreatedValue: number;
  totalOrdersCompleted: number;
  totalOrdersPending: number;
  totalCompletedSalesValue: number;
  totalCollectedAmount: number;
  totalOutstandingAmount: number;
}

export interface SalesBookSnapshot {
  year: number;
  month: number;
  monthLabel: string;
  billingMonthKey: string;
  generatedAtISO: string;
  generatedDateISO: string;
  jobsCreated: SalesBookJobRow[];
  ordersCompleted: SalesBookJobRow[];
  untrackedCompletedJobs: Job[];
  summary: SalesBookSummary;
}

export function getJobDescriptionSummary(job: Job): string {
  const itemDescs = (job.items || [])
    .map((it) => {
      const desc = (it.description || "").trim();
      const size = (it.size || "").trim();
      if (!desc) return "";
      return size ? `${desc} (${size})` : desc;
    })
    .filter(Boolean);
  if (itemDescs.length > 0) return itemDescs.join("; ");
  return (job.description || "CNC Job Work").trim();
}

export function computeOrderPaymentStatus(total: number, paid: number): OrderPaymentStatus {
  if (total <= 0) return "No Charge";
  if (paid >= total - 0.01) return "Paid";
  if (paid > 0) return "Partial";
  return "Unpaid";
}

/**
 * Builds an immutable, internally consistent Monthly Sales Book snapshot purely from
 * Job Work Orders, Customers, and Payments — completely independent of the Invoice module.
 *
 * - Jobs Created register strictly filters by job creation date (job.date || job.dateCreated).
 * - Orders Completed register strictly filters by actual completion date (job.dateCompleted).
 * - Historical completed jobs lacking dateCompleted are never guessed or altered; they are surfaced
 *   separately in `untrackedCompletedJobs` for data completeness awareness.
 */
export function buildSalesBookSnapshot(params: {
  year: number;
  month: number;
  jobs: Job[];
  payments: Payment[];
  customers: Customer[];
  now?: Date;
}): SalesBookSnapshot {
  const { year, month, jobs, payments, customers, now = new Date() } = params;
  const custMap = new Map(customers.map((c) => [c.id, c]));

  const toJobRow = (job: Job): SalesBookJobRow => {
    const customer = custMap.get(job.customerId);
    const customerName = job.customerName || customer?.name || "Customer";
    const createdDate = getJobCreatedDate(job);
    const completedDate = getJobCompletedDate(job);
    const orderValue = round2(Number(job.total) || 0);
    const amountPaid = round2(jobAdvance(job.id, payments));
    const balanceDue = Math.max(0, round2(jobBalance(job, payments)));

    return {
      job,
      jobNo: job.jobNo || job.id.slice(0, 8),
      customerName,
      createdDate,
      completedDate,
      description: getJobDescriptionSummary(job),
      orderValue,
      orderStatus: job.status || "Received",
      amountPaid,
      balanceDue,
      paymentStatus: computeOrderPaymentStatus(orderValue, amountPaid),
    };
  };

  // 1. All jobs created during the selected month (strictly by creation date)
  const jobsCreated = jobs
    .filter((j) => isDateInMonth(getJobCreatedDate(j), year, month))
    .map(toJobRow)
    .sort((a, b) => {
      if (a.createdDate !== b.createdDate) return a.createdDate.localeCompare(b.createdDate);
      return a.jobNo.localeCompare(b.jobNo);
    });

  // 2. All orders completed during the selected month (strictly by actual dateCompleted)
  const ordersCompleted = jobs
    .filter((j) => isDateInMonth(getJobCompletedDate(j), year, month))
    .map(toJobRow)
    .sort((a, b) => {
      if (a.completedDate !== b.completedDate) {
        return a.completedDate.localeCompare(b.completedDate);
      }
      return a.jobNo.localeCompare(b.jobNo);
    });

  // 3. Data completeness check: completed/delivered jobs missing a recorded completion date
  const untrackedCompletedJobs = jobs.filter(
    (j) => (j.status === "Completed" || j.status === "Delivered") && !getJobCompletedDate(j),
  );

  // 4. Monthly Financial Summary (computed purely from jobs and payments in this snapshot)
  const totalJobsCreated = jobsCreated.length;
  const totalJobsCreatedValue = round2(jobsCreated.reduce((s, r) => s + r.orderValue, 0));
  const totalOrdersCompleted = ordersCompleted.length;
  const totalOrdersPending = jobsCreated.filter(
    (r) => r.orderStatus === "Received" || r.orderStatus === "In Progress",
  ).length;
  const totalCompletedSalesValue = round2(ordersCompleted.reduce((s, r) => s + r.orderValue, 0));

  // Deduplicate payments recorded against the completed orders
  const completedJobIds = new Set(ordersCompleted.map((r) => r.job.id));
  const seenPaymentIds = new Set<string>();
  let totalCollectedAmount = 0;
  for (const p of payments) {
    if (p.jobId && completedJobIds.has(p.jobId) && !seenPaymentIds.has(p.id)) {
      seenPaymentIds.add(p.id);
      totalCollectedAmount += Number(p.amount) || 0;
    }
  }
  totalCollectedAmount = round2(totalCollectedAmount);

  const totalOutstandingAmount = round2(ordersCompleted.reduce((s, r) => s + r.balanceDue, 0));

  const mm = String(month).padStart(2, "0");

  return {
    year,
    month,
    monthLabel: formatMonthYearLabel(year, month),
    billingMonthKey: `${year}-${mm}`,
    generatedAtISO: now.toISOString(),
    generatedDateISO: todayISO(now),
    jobsCreated,
    ordersCompleted,
    untrackedCompletedJobs,
    summary: {
      totalJobsCreated,
      totalJobsCreatedValue,
      totalOrdersCompleted,
      totalOrdersPending,
      totalCompletedSalesValue,
      totalCollectedAmount,
      totalOutstandingAmount,
    },
  };
}
