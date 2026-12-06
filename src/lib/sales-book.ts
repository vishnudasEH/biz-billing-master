import {
  getInvoiceAssociatedPayments,
  getInvoiceLinkedJobs,
  isInvoiceActive,
  jobAdvance,
  jobBalance,
} from "./db";
import {
  computeTotals,
  determineTaxType,
  formatMonthYearLabel,
  getJobCompletedDate,
  getJobCreatedDate,
  isDateInMonth,
  nextInvoiceNo,
  round2,
  todayISO,
} from "./invoice-calc";
import type { Customer, Invoice, Job, JobStatus, LineItem, Payment, ShopProfile } from "./types";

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
  invoice: Invoice | null;
  invoiceNo: string;
}

export interface SalesBookInvoiceRow {
  invoice: Invoice;
  customer: Customer | null;
  customerName: string;
  relatedJobNos: string[];
  relatedCompletedJobNos: string[];
  invoiceDate: string;
  invoiceValue: number;
  amountCollected: number;
  outstanding: number;
  paymentStatus: "Paid" | "Partial" | "Unpaid";
}

export interface SalesBookSummary {
  totalJobsCreated: number;
  totalJobsCreatedValue: number;
  totalOrdersCompleted: number;
  totalOrdersPending: number;
  totalCompletedSalesValue: number;
  totalInvoicedAmount: number;
  totalCollectedAmount: number;
  totalOutstandingAmount: number;
  monthPaymentsCollected: number;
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
  ordersCompletedMissingInvoice: SalesBookJobRow[];
  untrackedCompletedJobs: Job[];
  compiledInvoices: SalesBookInvoiceRow[];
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

export function computeInvoicePaymentStatus(
  invoiceTotal: number,
  collected: number,
  explicitStatus?: Invoice["status"],
): "Paid" | "Partial" | "Unpaid" {
  if (explicitStatus === "Paid" || (invoiceTotal > 0 && collected >= invoiceTotal - 0.01)) {
    return "Paid";
  }
  if (collected > 0) return "Partial";
  return "Unpaid";
}

/** Finds the active invoice linked to a job (either via job.invoiceId or invoice.jobIds/jobId). */
export function findActiveInvoiceForJob(job: Job, activeInvoices: Invoice[]): Invoice | null {
  if (job.invoiceId) {
    const byId = activeInvoices.find((inv) => inv.id === job.invoiceId);
    if (byId) return byId;
  }
  const byReverseLink = activeInvoices.find(
    (inv) => inv.jobId === job.id || (inv.jobIds && inv.jobIds.includes(job.id)),
  );
  return byReverseLink ?? null;
}

/**
 * Builds an immutable, internally consistent Monthly Sales Book snapshot from real database records.
 * - Jobs Created register strictly filters by job creation date (job.date || job.dateCreated).
 * - Orders Completed register strictly filters by actual completion date (job.dateCompleted).
 * - Historical completed jobs lacking dateCompleted are never guessed or altered; they are surfaced
 *   separately in `untrackedCompletedJobs` for audit transparency.
 */
export function buildSalesBookSnapshot(params: {
  year: number;
  month: number;
  jobs: Job[];
  invoices: Invoice[];
  payments: Payment[];
  customers: Customer[];
  now?: Date;
}): SalesBookSnapshot {
  const { year, month, jobs, invoices, payments, customers, now = new Date() } = params;
  const activeInvoices = invoices.filter(isInvoiceActive);
  const custMap = new Map(customers.map((c) => [c.id, c]));

  const toJobRow = (job: Job): SalesBookJobRow => {
    const customer = custMap.get(job.customerId);
    const customerName = job.customerName || customer?.name || "Customer";
    const createdDate = getJobCreatedDate(job);
    const completedDate = getJobCompletedDate(job);
    const orderValue = round2(Number(job.total) || 0);
    const amountPaid = round2(jobAdvance(job.id, payments));
    const balanceDue = Math.max(0, round2(jobBalance(job, payments)));
    const invoice = findActiveInvoiceForJob(job, activeInvoices);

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
      invoice,
      invoiceNo: invoice?.invoiceNo || "",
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

  // 3. Audit check: completed/delivered jobs missing a recorded completion date
  const untrackedCompletedJobs = jobs.filter(
    (j) => (j.status === "Completed" || j.status === "Delivered") && !getJobCompletedDate(j),
  );

  // 4. Separate completed orders with existing active invoices vs those missing an invoice
  const ordersCompletedMissingInvoice = ordersCompleted.filter((row) => !row.invoice);

  // 5. Deduplicated compiled invoice register for all completed orders in the selected month
  const invoiceToCompletedJobs = new Map<string, SalesBookJobRow[]>();
  const invoiceMap = new Map<string, Invoice>();

  for (const row of ordersCompleted) {
    if (!row.invoice) continue;
    invoiceMap.set(row.invoice.id, row.invoice);
    const list = invoiceToCompletedJobs.get(row.invoice.id) ?? [];
    list.push(row);
    invoiceToCompletedJobs.set(row.invoice.id, list);
  }

  const compiledInvoices: SalesBookInvoiceRow[] = Array.from(invoiceMap.values())
    .map((inv) => {
      const customer = custMap.get(inv.customerId) ?? null;
      const linkedJobs = getInvoiceLinkedJobs(inv, jobs);
      const relatedJobNos = Array.from(new Set(linkedJobs.map((j) => j.jobNo || j.id.slice(0, 8))));
      const relatedCompletedJobNos = Array.from(
        new Set((invoiceToCompletedJobs.get(inv.id) ?? []).map((r) => r.jobNo)),
      );
      const assoc = getInvoiceAssociatedPayments(inv, jobs, payments);
      const invoiceValue = round2(Number(inv.totalAmount) || 0);
      const amountCollected = round2(assoc.totalAssociated);
      const outstanding = Math.max(0, round2(invoiceValue - amountCollected));
      const paymentStatus = computeInvoicePaymentStatus(invoiceValue, amountCollected, inv.status);

      return {
        invoice: inv,
        customer,
        customerName:
          customer?.name || (invoiceToCompletedJobs.get(inv.id)?.[0]?.customerName ?? "Customer"),
        relatedJobNos: relatedJobNos.length > 0 ? relatedJobNos : relatedCompletedJobNos,
        relatedCompletedJobNos,
        invoiceDate: inv.invoiceDate || "",
        invoiceValue,
        amountCollected,
        outstanding,
        paymentStatus,
      };
    })
    .sort((a, b) => {
      if (a.invoiceDate !== b.invoiceDate) return a.invoiceDate.localeCompare(b.invoiceDate);
      return a.invoice.invoiceNo.localeCompare(b.invoice.invoiceNo);
    });

  // 6. Summary metrics (computed consistently from this exact snapshot)
  const totalJobsCreated = jobsCreated.length;
  const totalJobsCreatedValue = round2(jobsCreated.reduce((s, r) => s + r.orderValue, 0));
  const totalOrdersCompleted = ordersCompleted.length;
  const totalOrdersPending = jobsCreated.filter(
    (r) => r.orderStatus === "Received" || r.orderStatus === "In Progress",
  ).length;
  const totalCompletedSalesValue = round2(ordersCompleted.reduce((s, r) => s + r.orderValue, 0));
  const totalInvoicedAmount = round2(compiledInvoices.reduce((s, r) => s + r.invoiceValue, 0));

  // Deduplicate payments tied to completed orders and their compiled invoices so nothing is double-counted
  const completedJobIds = new Set(ordersCompleted.map((r) => r.job.id));
  const compiledInvoiceIds = new Set(compiledInvoices.map((r) => r.invoice.id));
  const uniqueCollectedPaymentIds = new Set<string>();
  let totalCollectedAmount = 0;

  for (const p of payments) {
    const matchesJob = Boolean(p.jobId && completedJobIds.has(p.jobId));
    const matchesInv = Boolean(p.linkedInvoiceId && compiledInvoiceIds.has(p.linkedInvoiceId));
    if ((matchesJob || matchesInv) && !uniqueCollectedPaymentIds.has(p.id)) {
      uniqueCollectedPaymentIds.add(p.id);
      totalCollectedAmount += Number(p.amount) || 0;
    }
  }
  totalCollectedAmount = round2(totalCollectedAmount);

  // Total outstanding across compiled invoices + uninvoiced completed orders
  const invoicedOutstanding = compiledInvoices.reduce((s, r) => s + r.outstanding, 0);
  const uninvoicedOutstanding = ordersCompletedMissingInvoice.reduce((s, r) => s + r.balanceDue, 0);
  const totalOutstandingAmount = round2(invoicedOutstanding + uninvoicedOutstanding);

  // Total actual payments received during the selected calendar month (cashflow reference)
  const monthPaymentsCollected = round2(
    payments
      .filter((p) => isDateInMonth(p.date, year, month))
      .reduce((s, p) => s + (Number(p.amount) || 0), 0),
  );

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
    ordersCompletedMissingInvoice,
    untrackedCompletedJobs,
    compiledInvoices,
    summary: {
      totalJobsCreated,
      totalJobsCreatedValue,
      totalOrdersCompleted,
      totalOrdersPending,
      totalCompletedSalesValue,
      totalInvoicedAmount,
      totalCollectedAmount,
      totalOutstandingAmount,
      monthPaymentsCollected,
    },
  };
}

/**
 * Constructs a new GST Tax Invoice payload for a completed Job Work Order using the
 * exact existing numbering, tax type, HSN (998831), and rounding rules of the application.
 */
export function buildInvoicePayloadForCompletedJob(params: {
  job: Job;
  customer: Customer | null;
  shopProfile: ShopProfile;
  existingInvoiceNos: string[];
  payments: Payment[];
  billingMonthKey: string;
}): Omit<Invoice, "id"> {
  const { job, customer, shopProfile, existingInvoiceNos, payments, billingMonthKey } = params;
  const invoiceNo = nextInvoiceNo(existingInvoiceNos, shopProfile.invoicePrefix || "BWK-");
  const gstRate = shopProfile.defaultGstRate ?? 18;
  const taxType = determineTaxType(
    shopProfile.stateCode,
    customer?.stateCode || shopProfile.stateCode,
  );

  const lineItems: LineItem[] = [];
  let sl = 1;
  if (job.items && job.items.length > 0) {
    for (const it of job.items) {
      const amount = round2(Number(it.amount) || 0);
      lineItems.push({
        slNo: sl++,
        description: `[${job.jobNo || "JW"}] ${it.description || "CNC Job Work"}${it.size ? ` (${it.size})` : ""}`,
        hsnSacCode: "998831",
        quantity: 1,
        unit: "Job",
        ratePerUnit: amount,
        amount,
      });
    }
  } else {
    const amount = round2(Number(job.total) || 0);
    lineItems.push({
      slNo: sl++,
      description: `[${job.jobNo || "JW"}] ${job.description || "CNC Wood Job Work"}`,
      hsnSacCode: "998831",
      quantity: 1,
      unit: "Job",
      ratePerUnit: amount,
      amount,
    });
  }

  const totals = computeTotals(lineItems, taxType, gstRate);
  const paidForJob = round2(jobAdvance(job.id, payments));
  const status: Invoice["status"] =
    totals.totalAmount > 0 && paidForJob >= totals.totalAmount - 0.01 ? "Paid" : "Sent";

  const invoiceDate = getJobCompletedDate(job) || todayISO();

  return {
    invoiceNo,
    invoiceDate,
    customerId: job.customerId,
    lineItems,
    taxableValue: totals.taxableValue,
    taxType,
    cgstRate: taxType === "IGST" ? 0 : gstRate / 2,
    cgstAmount: totals.cgstAmount,
    sgstRate: taxType === "IGST" ? 0 : gstRate / 2,
    sgstAmount: totals.sgstAmount,
    igstRate: taxType === "IGST" ? gstRate : 0,
    igstAmount: totals.igstAmount,
    roundOff: totals.roundOff,
    totalAmount: totals.totalAmount,
    status,
    jobId: job.id,
    jobIds: [job.id],
    billingMonth: billingMonthKey,
    notes: `Compiled via Monthly Sales Book (${billingMonthKey}) for Job ${job.jobNo || job.id}`,
    createdAt: new Date().toISOString(),
  };
}
