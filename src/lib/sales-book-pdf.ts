import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { EMPTY_PROFILE } from "./db";
import { formatDate, formatINR, getMonthDateBounds } from "./invoice-calc";
import { LOGO_PNG_BASE64 } from "./logo-data";
import type { SalesBookSnapshot } from "./sales-book";
import type { ShopProfile } from "./types";

const M = 14; // page margin in mm
const AMBER_DARK: [number, number, number] = [120, 53, 15]; // #78350f
const STONE_DARK: [number, number, number] = [28, 25, 23]; // #1c1917
const STONE_MUTED: [number, number, number] = [100, 95, 90];
const BORDER_LIGHT: [number, number, number] = [214, 211, 209];
const TINT_AMBER: [number, number, number] = [254, 249, 240];
const TINT_ROW: [number, number, number] = [250, 249, 247];

function drawSectionHeader(pdf: jsPDF, sectionNo: string, title: string, subtitle: string): number {
  const W = pdf.internal.pageSize.getWidth();
  let y = 16;

  pdf.setFillColor(...AMBER_DARK);
  pdf.rect(M, y, 3, 11, "F");

  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(8.5);
  pdf.setTextColor(...AMBER_DARK);
  pdf.text(sectionNo.toUpperCase(), M + 6, y + 3.5);

  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(14);
  pdf.setTextColor(...STONE_DARK);
  pdf.text(title, M + 6, y + 9.5);

  y += 14;
  if (subtitle) {
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(8.5);
    pdf.setTextColor(...STONE_MUTED);
    pdf.text(subtitle, M, y);
    y += 5;
  }

  pdf.setDrawColor(...BORDER_LIGHT);
  pdf.setLineWidth(0.3);
  pdf.line(M, y, W - M, y);
  pdf.setTextColor(0);
  pdf.setDrawColor(0);
  return y + 6;
}

function drawEmptyNotice(pdf: jsPDF, y: number, message: string): number {
  const W = pdf.internal.pageSize.getWidth();
  const CW = W - M * 2;
  pdf.setFillColor(...TINT_ROW);
  pdf.setDrawColor(...BORDER_LIGHT);
  pdf.setLineWidth(0.3);
  pdf.roundedRect(M, y, CW, 16, 2, 2, "FD");
  pdf.setFont("helvetica", "italic");
  pdf.setFontSize(9.5);
  pdf.setTextColor(...STONE_MUTED);
  pdf.text(message, W / 2, y + 9.5, { align: "center" });
  pdf.setTextColor(0);
  return y + 22;
}

/**
 * Builds the consolidated Monthly Sales Book PDF containing strictly:
 *  Section 1 - Monthly Sales Book Cover
 *  Section 2 - Monthly Financial Summary
 *  Section 3 - Complete Job Register (created in selected month)
 *  Section 4 - Completed Orders Register (completed in selected month)
 */
export function buildSalesBookPdf(
  snapshot: SalesBookSnapshot,
  shopProfile?: ShopProfile | null,
): jsPDF {
  const shop = { ...EMPTY_PROFILE, ...(shopProfile || {}) };
  const pdf = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait" });
  const W = pdf.internal.pageSize.getWidth();
  const H = pdf.internal.pageSize.getHeight();
  const CW = W - M * 2;
  const bounds = getMonthDateBounds(snapshot.year, snapshot.month);

  // =========================================================================
  // SECTION 1: MONTHLY SALES BOOK COVER
  // =========================================================================
  pdf.setFillColor(...STONE_DARK);
  pdf.rect(0, 0, W, 56, "F");
  pdf.setFillColor(...AMBER_DARK);
  pdf.rect(0, 56, W, 3, "F");

  let textOffsetX = M;
  try {
    pdf.addImage(LOGO_PNG_BASE64, "PNG", M, 12, 30, 30);
    textOffsetX = M + 36;
  } catch {
    textOffsetX = M;
  }

  pdf.setTextColor(255, 255, 255);
  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(18);
  pdf.text(shop.businessName || "BALAJI WOOD KRAFT", textOffsetX, 21);

  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(8.5);
  pdf.setTextColor(235, 225, 215);
  const addrLines = pdf.splitTextToSize(shop.address || "", W - textOffsetX - M) as string[];
  pdf.text(addrLines.slice(0, 2), textOffsetX, 28);

  const contactBits = [
    shop.phone ? `Phone: ${shop.phone}` : "",
    shop.email ? `Email: ${shop.email}` : "",
  ].filter(Boolean);
  if (contactBits.length > 0) {
    pdf.text(contactBits.join("   |   "), textOffsetX, 41);
  }

  // Cover main title block
  let y = 78;
  pdf.setTextColor(...AMBER_DARK);
  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(10);
  pdf.text("MONTHLY JOB & SALES SUMMARY REPORT", M, y);

  y += 11;
  pdf.setTextColor(...STONE_DARK);
  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(26);
  pdf.text("Monthly Sales Book", M, y);

  y += 11;
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(15);
  pdf.setTextColor(...AMBER_DARK);
  pdf.text(snapshot.monthLabel, M, y);

  y += 8;
  pdf.setFontSize(9);
  pdf.setTextColor(...STONE_MUTED);
  pdf.text(
    `Reporting Period: ${formatDate(bounds.start)} to ${formatDate(bounds.end)}    |    Generated On: ${formatDate(snapshot.generatedDateISO)}`,
    M,
    y,
  );

  y += 10;
  pdf.setDrawColor(...BORDER_LIGHT);
  pdf.setLineWidth(0.35);
  pdf.line(M, y, W - M, y);
  y += 10;

  // Cover KPI Grid (2 rows x 3 cards)
  const coverKpis: { label: string; value: string; note: string }[] = [
    {
      label: "JOBS CREATED",
      value: String(snapshot.summary.totalJobsCreated),
      note: `Order Value: Rs. ${formatINR(snapshot.summary.totalJobsCreatedValue)}`,
    },
    {
      label: "ORDERS COMPLETED",
      value: String(snapshot.summary.totalOrdersCompleted),
      note: "By actual completion date",
    },
    {
      label: "PENDING / IN PROGRESS",
      value: String(snapshot.summary.totalOrdersPending),
      note: "From jobs created in month",
    },
    {
      label: "COMPLETED SALES VALUE",
      value: `Rs. ${formatINR(snapshot.summary.totalCompletedSalesValue)}`,
      note: "Total value of completed orders",
    },
    {
      label: "TOTAL COLLECTED",
      value: `Rs. ${formatINR(snapshot.summary.totalCollectedAmount)}`,
      note: "Payments on completed orders",
    },
    {
      label: "OUTSTANDING BALANCE",
      value: `Rs. ${formatINR(snapshot.summary.totalOutstandingAmount)}`,
      note: "Remaining balance receivable",
    },
  ];

  const cardGap = 4;
  const cardW = (CW - cardGap * 2) / 3;
  const cardH = 24;

  coverKpis.forEach((kpi, idx) => {
    const col = idx % 3;
    const row = Math.floor(idx / 3);
    const cx = M + col * (cardW + cardGap);
    const cy = y + row * (cardH + cardGap);

    pdf.setFillColor(...TINT_AMBER);
    pdf.setDrawColor(...BORDER_LIGHT);
    pdf.setLineWidth(0.25);
    pdf.roundedRect(cx, cy, cardW, cardH, 2, 2, "FD");

    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(7);
    pdf.setTextColor(...STONE_MUTED);
    pdf.text(kpi.label, cx + 3.5, cy + 6);

    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(12);
    pdf.setTextColor(...STONE_DARK);
    pdf.text(kpi.value, cx + 3.5, cy + 14.5);

    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(7.2);
    pdf.setTextColor(...AMBER_DARK);
    pdf.text(kpi.note, cx + 3.5, cy + 20.5);
  });

  y += cardH * 2 + cardGap + 14;

  // Contents Box (strictly 4 sections)
  pdf.setFillColor(...TINT_ROW);
  pdf.setDrawColor(...BORDER_LIGHT);
  pdf.roundedRect(M, y, CW, 44, 2, 2, "FD");

  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(9.5);
  pdf.setTextColor(...STONE_DARK);
  pdf.text("Contents of This Monthly Sales Book", M + 5, y + 8);

  const tocItems: [string, string][] = [
    ["Section 1", "Monthly Sales Book Cover & Overview"],
    ["Section 2", "Monthly Financial Summary"],
    [
      "Section 3",
      `Complete Job Register — All Jobs Created in ${snapshot.monthLabel} (${snapshot.jobsCreated.length})`,
    ],
    [
      "Section 4",
      `Completed Orders Register — Orders Completed in ${snapshot.monthLabel} (${snapshot.ordersCompleted.length})`,
    ],
  ];

  let tocY = y + 15.5;
  for (const [sec, desc] of tocItems) {
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(8.5);
    pdf.setTextColor(...AMBER_DARK);
    pdf.text(sec, M + 5, tocY);
    pdf.setFont("helvetica", "normal");
    pdf.setTextColor(...STONE_DARK);
    pdf.text(desc, M + 27, tocY);
    tocY += 6.8;
  }

  // =========================================================================
  // SECTION 2: MONTHLY FINANCIAL SUMMARY
  // =========================================================================
  pdf.addPage();
  y = drawSectionHeader(
    pdf,
    "Section 2",
    "Monthly Financial Summary",
    `${snapshot.monthLabel} (${formatDate(bounds.start)} to ${formatDate(bounds.end)})`,
  );

  autoTable(pdf, {
    startY: y,
    margin: { left: M, right: M, bottom: 20 },
    theme: "grid",
    styles: {
      fontSize: 9,
      cellPadding: 3,
      lineColor: BORDER_LIGHT,
      lineWidth: 0.25,
      textColor: STONE_DARK,
    },
    headStyles: {
      fillColor: STONE_DARK,
      textColor: [255, 255, 255],
      fontStyle: "bold",
    },
    columnStyles: {
      0: { cellWidth: 70, fontStyle: "bold" },
      1: { cellWidth: 42, halign: "right", fontStyle: "bold" },
      2: { cellWidth: "auto", textColor: STONE_MUTED, fontSize: 8 },
    },
    head: [["Metric", "Value", "Basis / Scope"]],
    body: [
      [
        "Total Jobs Created",
        String(snapshot.summary.totalJobsCreated),
        `Orders created between ${formatDate(bounds.start)} and ${formatDate(bounds.end)}`,
      ],
      [
        "Total Value of Jobs Created",
        `Rs. ${formatINR(snapshot.summary.totalJobsCreatedValue)}`,
        "Combined order value of all jobs created in the selected month",
      ],
      [
        "Total Orders Completed",
        String(snapshot.summary.totalOrdersCompleted),
        "Orders with actual completion date in the selected month",
      ],
      [
        "Total Pending / In-Progress Orders",
        String(snapshot.summary.totalOrdersPending),
        "Jobs created in the selected month still Received or In Progress",
      ],
      [
        "Total Sales Value of Completed Orders",
        `Rs. ${formatINR(snapshot.summary.totalCompletedSalesValue)}`,
        "Combined final order value of orders completed in the selected month",
      ],
      [
        "Total Collected Amount",
        `Rs. ${formatINR(snapshot.summary.totalCollectedAmount)}`,
        "Payments recorded against orders completed in the selected month",
      ],
      [
        "Total Outstanding Amount",
        `Rs. ${formatINR(snapshot.summary.totalOutstandingAmount)}`,
        "Remaining unpaid balance on orders completed in the selected month",
      ],
    ],
  });

  y = (pdf as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 8;

  if (snapshot.untrackedCompletedJobs.length > 0) {
    pdf.setFillColor(...TINT_ROW);
    pdf.setDrawColor(...BORDER_LIGHT);
    pdf.roundedRect(M, y, CW, 16, 2, 2, "FD");
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(8.5);
    pdf.setTextColor(...STONE_DARK);
    pdf.text(
      `Data Completeness Notice: ${snapshot.untrackedCompletedJobs.length} historical Completed/Delivered order(s) have no completion date recorded.`,
      M + 4,
      y + 6.5,
    );
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(7.8);
    pdf.setTextColor(...STONE_MUTED);
    pdf.text(
      "Completion dates are never estimated. Edit those jobs on the Jobs page to record their completion date if needed.",
      M + 4,
      y + 12,
    );
  }

  // =========================================================================
  // SECTION 3: COMPLETE JOB REGISTER (ALL JOBS CREATED IN SELECTED MONTH)
  // =========================================================================
  pdf.addPage();
  y = drawSectionHeader(
    pdf,
    "Section 3",
    "Complete Job Register",
    `All job work orders created during ${snapshot.monthLabel} (regardless of completion status)`,
  );

  if (snapshot.jobsCreated.length === 0) {
    drawEmptyNotice(pdf, y, `No job work orders were created during ${snapshot.monthLabel}.`);
  } else {
    autoTable(pdf, {
      startY: y,
      margin: { left: M, right: M, bottom: 20 },
      theme: "grid",
      styles: {
        fontSize: 7.4,
        cellPadding: 1.6,
        lineColor: BORDER_LIGHT,
        lineWidth: 0.2,
        textColor: STONE_DARK,
        overflow: "linebreak",
      },
      headStyles: {
        fillColor: STONE_DARK,
        textColor: [255, 255, 255],
        fontStyle: "bold",
        fontSize: 7.4,
      },
      alternateRowStyles: { fillColor: TINT_ROW },
      columnStyles: {
        0: { cellWidth: 19, fontStyle: "bold" },
        1: { cellWidth: 28 },
        2: { cellWidth: 19 },
        3: { cellWidth: "auto" },
        4: { cellWidth: 23, halign: "right" },
        5: { cellWidth: 19 },
        6: { cellWidth: 18 },
        7: { cellWidth: 19 },
      },
      head: [
        [
          "Job No",
          "Customer",
          "Created",
          "Description",
          "Order Value",
          "Status",
          "Payment",
          "Completed",
        ],
      ],
      body: [
        ...snapshot.jobsCreated.map((r) => [
          r.jobNo,
          r.customerName,
          formatDate(r.createdDate),
          r.description,
          `Rs. ${formatINR(r.orderValue)}`,
          r.orderStatus,
          r.paymentStatus,
          r.completedDate ? formatDate(r.completedDate) : "—",
        ]),
        [
          {
            content: `Total (${snapshot.jobsCreated.length} order${snapshot.jobsCreated.length === 1 ? "" : "s"})`,
            colSpan: 4,
            styles: { fontStyle: "bold", halign: "right", fillColor: TINT_AMBER },
          },
          {
            content: `Rs. ${formatINR(snapshot.summary.totalJobsCreatedValue)}`,
            styles: { fontStyle: "bold", halign: "right", fillColor: TINT_AMBER },
          },
          {
            content: "",
            colSpan: 3,
            styles: { fillColor: TINT_AMBER },
          },
        ],
      ],
    });
  }

  // =========================================================================
  // SECTION 4: COMPLETED ORDERS REGISTER (BY ACTUAL COMPLETION DATE)
  // =========================================================================
  pdf.addPage();
  y = drawSectionHeader(
    pdf,
    "Section 4",
    "Completed Orders Register",
    `All orders completed during ${snapshot.monthLabel} (filtered strictly by actual completion date)`,
  );

  if (snapshot.ordersCompleted.length === 0) {
    drawEmptyNotice(pdf, y, `No orders were completed during ${snapshot.monthLabel}.`);
  } else {
    autoTable(pdf, {
      startY: y,
      margin: { left: M, right: M, bottom: 20 },
      theme: "grid",
      styles: {
        fontSize: 7.6,
        cellPadding: 1.8,
        lineColor: BORDER_LIGHT,
        lineWidth: 0.2,
        textColor: STONE_DARK,
        overflow: "linebreak",
      },
      headStyles: {
        fillColor: AMBER_DARK,
        textColor: [255, 255, 255],
        fontStyle: "bold",
        fontSize: 7.6,
      },
      alternateRowStyles: { fillColor: TINT_ROW },
      columnStyles: {
        0: { cellWidth: 20, fontStyle: "bold" },
        1: { cellWidth: 30 },
        2: { cellWidth: 20 },
        3: { cellWidth: 20 },
        4: { cellWidth: "auto" },
        5: { cellWidth: 25, halign: "right" },
        6: { cellWidth: 19 },
      },
      head: [
        ["Job No", "Customer", "Created", "Completed", "Description", "Final Value", "Payment"],
      ],
      body: [
        ...snapshot.ordersCompleted.map((r) => [
          r.jobNo,
          r.customerName,
          formatDate(r.createdDate),
          formatDate(r.completedDate),
          r.description,
          `Rs. ${formatINR(r.orderValue)}`,
          r.paymentStatus,
        ]),
        [
          {
            content: `Total Completed (${snapshot.ordersCompleted.length} order${snapshot.ordersCompleted.length === 1 ? "" : "s"})`,
            colSpan: 5,
            styles: { fontStyle: "bold", halign: "right", fillColor: TINT_AMBER },
          },
          {
            content: `Rs. ${formatINR(snapshot.summary.totalCompletedSalesValue)}`,
            styles: { fontStyle: "bold", halign: "right", fillColor: TINT_AMBER },
          },
          {
            content: "",
            styles: { fillColor: TINT_AMBER },
          },
        ],
      ],
    });
  }

  // =========================================================================
  // GLOBAL PAGE NUMBERING FOOTER ("Page X of Y") ON EVERY PAGE
  // =========================================================================
  const totalPages = pdf.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    pdf.setPage(p);
    pdf.setDrawColor(...BORDER_LIGHT);
    pdf.setLineWidth(0.2);
    pdf.line(M, H - 10, W - M, H - 10);

    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(7.5);
    pdf.setTextColor(...STONE_MUTED);
    pdf.text(
      `${shop.businessName || "Balaji Wood Kraft"} · Monthly Sales Book (${snapshot.monthLabel})`,
      M,
      H - 6,
    );
    pdf.text(`Page ${p} of ${totalPages}`, W - M, H - 6, { align: "right" });
  }

  return pdf;
}

export function downloadSalesBookPdf(
  snapshot: SalesBookSnapshot,
  shopProfile?: ShopProfile | null,
) {
  const pdf = buildSalesBookPdf(snapshot, shopProfile);
  const safeMonth = snapshot.billingMonthKey.replace(/[^\w-]+/g, "_");
  pdf.save(`BalajiWoodKraft_Monthly_Sales_Book_${safeMonth}.pdf`);
}
