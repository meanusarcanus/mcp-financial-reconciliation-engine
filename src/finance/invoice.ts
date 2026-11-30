import { Decimal, toDecimal, formatQuantized, quantize, RoundingMode } from "./decimal.js";

export interface LineItemInput {
  id?: string;
  description?: string;
  quantity: string | number;
  unitPrice: string | number;
  discountAmount?: string | number;
  taxRatePercent?: string | number;
  claimedLineTotal?: string | number;
}

export interface ReconcileInvoiceInput {
  lineItems: LineItemInput[];
  claimedSubtotal?: string | number;
  claimedTaxTotal?: string | number;
  claimedGrandTotal: string | number;
  currencyDecimals?: number;
  roundingMode?: RoundingMode;
}

export interface LineDiscrepancy {
  type: "LINE_ITEM_MATH" | "SUBTOTAL_MISMATCH" | "TAX_TOTAL_MISMATCH" | "GRAND_TOTAL_MISMATCH" | "DISCOUNT_EXCEEDS_GROSS";
  lineId?: string;
  lineIndex?: number;
  description?: string;
  claimed?: string;
  calculated?: string;
  delta?: string;
  message: string;
}

export interface ReconcileInvoiceResult {
  isReconciled: boolean;
  exactSubtotal: string;
  exactTaxTotal: string;
  exactGrandTotal: string;
  claimedGrandTotal: string;
  grandTotalDelta: string;
  lineCount: number;
  lineDiscrepancies: LineDiscrepancy[];
  auditSummary: string;
}

export function auditInvoiceMath(input: ReconcileInvoiceInput): ReconcileInvoiceResult {
  const decimals = input.currencyDecimals ?? 2;
  const roundingMode: RoundingMode = input.roundingMode ?? "HALF_UP";

  const claimedGrandTotalDec = toDecimal(input.claimedGrandTotal, "claimedGrandTotal");
  const claimedGrandTotalStr = formatQuantized(claimedGrandTotalDec, decimals, roundingMode);

  let claimedSubtotalDec: Decimal | null = null;
  let claimedSubtotalStr: string | null = null;
  if (input.claimedSubtotal !== undefined && input.claimedSubtotal !== null) {
    claimedSubtotalDec = toDecimal(input.claimedSubtotal, "claimedSubtotal");
    claimedSubtotalStr = formatQuantized(claimedSubtotalDec, decimals, roundingMode);
  }

  let claimedTaxTotalDec: Decimal | null = null;
  let claimedTaxTotalStr: string | null = null;
  if (input.claimedTaxTotal !== undefined && input.claimedTaxTotal !== null) {
    claimedTaxTotalDec = toDecimal(input.claimedTaxTotal, "claimedTaxTotal");
    claimedTaxTotalStr = formatQuantized(claimedTaxTotalDec, decimals, roundingMode);
  }

  let runningSubtotal = new Decimal(0);
  let runningTaxTotal = new Decimal(0);
  const discrepancies: LineDiscrepancy[] = [];

  const lineCount = input.lineItems.length;

  input.lineItems.forEach((item, index) => {
    const lineId = item.id || `line-${index + 1}`;
    const desc = item.description || `Item ${index + 1}`;
    const qty = toDecimal(item.quantity, `${lineId}.quantity`);
    const unitPrice = toDecimal(item.unitPrice, `${lineId}.unitPrice`);
    const discount = toDecimal(item.discountAmount ?? "0", `${lineId}.discountAmount`);
    const taxRate = toDecimal(item.taxRatePercent ?? "0", `${lineId}.taxRatePercent`);

    // line gross = qty * unitPrice
    const gross = qty.times(unitPrice);

    // check if discount exceeds gross
    if (discount.greaterThan(gross)) {
      discrepancies.push({
        type: "DISCOUNT_EXCEEDS_GROSS",
        lineId,
        lineIndex: index,
        description: desc,
        calculated: formatQuantized(gross, decimals, roundingMode),
        claimed: formatQuantized(discount, decimals, roundingMode),
        delta: formatQuantized(discount.minus(gross), decimals, roundingMode),
        message: `Line '${lineId}' discount (${formatQuantized(discount, decimals, roundingMode)}) exceeds line gross amount (${formatQuantized(gross, decimals, roundingMode)})`
      });
    }

    // line net subtotal = gross - discount
    const netSubtotal = gross.minus(discount);
    const lineSubtotalRounded = quantize(netSubtotal, decimals, roundingMode);

    // line tax = line subtotal * (taxRatePercent / 100)
    const lineTax = lineSubtotalRounded.times(taxRate).dividedBy(new Decimal(100));
    const lineTaxRounded = quantize(lineTax, decimals, roundingMode);

    const lineTotal = lineSubtotalRounded.plus(lineTaxRounded);

    // Check optional line claimed total
    if (item.claimedLineTotal !== undefined && item.claimedLineTotal !== null) {
      const claimedLineTotalDec = toDecimal(item.claimedLineTotal, `${lineId}.claimedLineTotal`);
      const lineTotalDiff = claimedLineTotalDec.minus(lineTotal);
      if (!lineTotalDiff.isZero()) {
        discrepancies.push({
          type: "LINE_ITEM_MATH",
          lineId,
          lineIndex: index,
          description: desc,
          claimed: formatQuantized(claimedLineTotalDec, decimals, roundingMode),
          calculated: formatQuantized(lineTotal, decimals, roundingMode),
          delta: formatQuantized(lineTotalDiff, decimals, roundingMode),
          message: `Line '${lineId}' claimed total (${formatQuantized(claimedLineTotalDec, decimals, roundingMode)}) does not match calculated total (${formatQuantized(lineTotal, decimals, roundingMode)})`
        });
      }
    }

    runningSubtotal = runningSubtotal.plus(lineSubtotalRounded);
    runningTaxTotal = runningTaxTotal.plus(lineTaxRounded);
  });

  const exactSubtotalStr = formatQuantized(runningSubtotal, decimals, roundingMode);
  const exactTaxTotalStr = formatQuantized(runningTaxTotal, decimals, roundingMode);
  const exactGrandTotal = runningSubtotal.plus(runningTaxTotal);
  const exactGrandTotalStr = formatQuantized(exactGrandTotal, decimals, roundingMode);

  // Subtotal comparison
  if (claimedSubtotalDec !== null) {
    const subtotalDiff = claimedSubtotalDec.minus(runningSubtotal);
    if (!subtotalDiff.isZero()) {
      discrepancies.push({
        type: "SUBTOTAL_MISMATCH",
        claimed: claimedSubtotalStr!,
        calculated: exactSubtotalStr,
        delta: formatQuantized(subtotalDiff, decimals, roundingMode),
        message: `Claimed subtotal (${claimedSubtotalStr}) differs from exact calculated subtotal (${exactSubtotalStr}) by ${formatQuantized(subtotalDiff, decimals, roundingMode)}`
      });
    }
  }

  // Tax total comparison
  if (claimedTaxTotalDec !== null) {
    const taxDiff = claimedTaxTotalDec.minus(runningTaxTotal);
    if (!taxDiff.isZero()) {
      discrepancies.push({
        type: "TAX_TOTAL_MISMATCH",
        claimed: claimedTaxTotalStr!,
        calculated: exactTaxTotalStr,
        delta: formatQuantized(taxDiff, decimals, roundingMode),
        message: `Claimed tax total (${claimedTaxTotalStr}) differs from exact calculated tax total (${exactTaxTotalStr}) by ${formatQuantized(taxDiff, decimals, roundingMode)}`
      });
    }
  }

  // Grand total delta = claimedGrandTotal - exactGrandTotal
  const grandTotalDeltaDec = claimedGrandTotalDec.minus(exactGrandTotal);
  const grandTotalDeltaStr = formatQuantized(grandTotalDeltaDec, decimals, roundingMode);

  if (!grandTotalDeltaDec.isZero()) {
    discrepancies.push({
      type: "GRAND_TOTAL_MISMATCH",
      claimed: claimedGrandTotalStr,
      calculated: exactGrandTotalStr,
      delta: grandTotalDeltaStr,
      message: `Claimed grand total (${claimedGrandTotalStr}) differs from exact grand total (${exactGrandTotalStr}) by ${grandTotalDeltaStr}`
    });
  }

  const isReconciled = discrepancies.length === 0 && grandTotalDeltaDec.isZero();

  let auditSummary = "";
  if (isReconciled) {
    auditSummary = `AUDIT PASSED: All ${lineCount} line items deterministically reconciled. Exact Subtotal: ${exactSubtotalStr}, Exact Tax: ${exactTaxTotalStr}, Grand Total: ${exactGrandTotalStr}. Zero floating-point drift.`;
  } else {
    auditSummary = `AUDIT FAILED: ${discrepancies.length} discrepancy(ies) detected across ${lineCount} line items. Claimed Grand Total: ${claimedGrandTotalStr}, Exact Grand Total: ${exactGrandTotalStr}, Delta: ${grandTotalDeltaStr}.`;
  }

  return {
    isReconciled,
    exactSubtotal: exactSubtotalStr,
    exactTaxTotal: exactTaxTotalStr,
    exactGrandTotal: exactGrandTotalStr,
    claimedGrandTotal: claimedGrandTotalStr,
    grandTotalDelta: grandTotalDeltaStr,
    lineCount,
    lineDiscrepancies: discrepancies,
    auditSummary
  };
}
