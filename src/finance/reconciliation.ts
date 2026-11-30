import { Decimal, toDecimal, formatQuantized } from "./decimal.js";

export interface TransactionItem {
  id: string;
  date: string;
  amount: string | number;
  reference?: string;
}

export interface InvoiceItem {
  id: string;
  dueDate?: string;
  openAmount: string | number;
  counterparty?: string;
}

export interface MatchStatementInput {
  transactions: TransactionItem[];
  invoices: InvoiceItem[];
  toleranceAmount?: string | number;
  maxSubsetSize?: number;
}

export interface ExactMatchResult {
  transactionId: string;
  invoiceId: string;
  transactionAmount: string;
  invoiceAmount: string;
  delta: string;
  dateDifferenceDays?: number;
  reference?: string;
  counterparty?: string;
}

export interface SubsetMatchResult {
  transactionId: string;
  invoiceIds: string[];
  transactionAmount: string;
  invoiceTotal: string;
  delta: string;
}

export interface MatchStatementResult {
  exactMatches: ExactMatchResult[];
  subsetMatches: SubsetMatchResult[];
  unmatchedTransactions: Array<{ id: string; date: string; amount: string; reference?: string }>;
  unmatchedInvoices: Array<{ id: string; dueDate?: string; openAmount: string; counterparty?: string }>;
  totalMatchedAmount: string;
}

function calculateDayDiff(d1Str?: string, d2Str?: string): number | undefined {
  if (!d1Str || !d2Str) return undefined;
  const t1 = Date.parse(d1Str);
  const t2 = Date.parse(d2Str);
  if (isNaN(t1) || isNaN(t2)) return undefined;
  const diffMs = Math.abs(t1 - t2);
  return Math.round(diffMs / (1000 * 60 * 60 * 24));
}

export function reconcileStatement(input: MatchStatementInput): MatchStatementResult {
  const tolerance = toDecimal(input.toleranceAmount ?? "0.00", "toleranceAmount").abs();
  const maxSubsetSize = Math.max(1, Math.min(5, input.maxSubsetSize ?? 3));

  // Parse transactions
  const txPool = input.transactions.map((tx, idx) => {
    const amt = toDecimal(tx.amount, `transactions[${idx}].amount`);
    return {
      raw: tx,
      id: tx.id,
      date: tx.date,
      amount: amt,
      amountStr: formatQuantized(amt, 2),
      reference: tx.reference,
      matched: false
    };
  });

  // Parse invoices
  const invPool = input.invoices.map((inv, idx) => {
    const amt = toDecimal(inv.openAmount, `invoices[${idx}].openAmount`);
    return {
      raw: inv,
      id: inv.id,
      dueDate: inv.dueDate,
      amount: amt,
      amountStr: formatQuantized(amt, 2),
      counterparty: inv.counterparty,
      matched: false
    };
  });

  const exactMatches: ExactMatchResult[] = [];
  let totalMatched = new Decimal(0);

  // Pass 1: Exact 1-to-1 matching
  for (const tx of txPool) {
    if (tx.matched) continue;

    let bestInvIdx = -1;
    let minDelta = tolerance.plus(1);
    let minDayDiff = Infinity;

    for (let j = 0; j < invPool.length; j++) {
      const inv = invPool[j];
      if (inv.matched) continue;

      const delta = tx.amount.minus(inv.amount).abs();
      if (delta.lessThanOrEqualTo(tolerance)) {
        const dayDiff = calculateDayDiff(tx.date, inv.dueDate) ?? 9999;
        // Prioritize exact zero delta, then smaller delta, then smaller dayDiff
        if (
          delta.lessThan(minDelta) ||
          (delta.equals(minDelta) && dayDiff < minDayDiff)
        ) {
          minDelta = delta;
          minDayDiff = dayDiff;
          bestInvIdx = j;
        }
      }
    }

    if (bestInvIdx !== -1) {
      const matchedInv = invPool[bestInvIdx];
      tx.matched = true;
      matchedInv.matched = true;

      const delta = tx.amount.minus(matchedInv.amount);
      const dayDiff = calculateDayDiff(tx.date, matchedInv.dueDate);

      exactMatches.push({
        transactionId: tx.id,
        invoiceId: matchedInv.id,
        transactionAmount: tx.amountStr,
        invoiceAmount: matchedInv.amountStr,
        delta: formatQuantized(delta, 2),
        dateDifferenceDays: dayDiff,
        reference: tx.reference,
        counterparty: matchedInv.counterparty
      });

      totalMatched = totalMatched.plus(tx.amount);
    }
  }

  // Pass 2: Bounded subset-sum matching for remaining transactions (1 lump payment to multiple invoices)
  const subsetMatches: SubsetMatchResult[] = [];

  for (const tx of txPool) {
    if (tx.matched) continue;

    const availableInvs = invPool.filter((inv) => !inv.matched);
    if (availableInvs.length < 2) continue;

    let bestSubset: typeof availableInvs | null = null;
    let bestDelta = tolerance.plus(1);

    // Recursively search subsets of size 2 up to maxSubsetSize
    function findSubset(
      startIndex: number,
      currentSubset: typeof availableInvs,
      currentSum: Decimal,
      targetSize: number
    ) {
      if (currentSubset.length === targetSize) {
        const delta = tx.amount.minus(currentSum).abs();
        if (delta.lessThanOrEqualTo(tolerance)) {
          if (delta.lessThan(bestDelta)) {
            bestDelta = delta;
            bestSubset = [...currentSubset];
          }
        }
        return;
      }

      for (let i = startIndex; i < availableInvs.length; i++) {
        const nextInv = availableInvs[i];
        const nextSum = currentSum.plus(nextInv.amount);

        // Prune if nextSum significantly exceeds tx.amount + tolerance and amounts are positive
        if (nextInv.amount.isPositive() && nextSum.minus(tx.amount).greaterThan(tolerance)) {
          continue;
        }

        currentSubset.push(nextInv);
        findSubset(i + 1, currentSubset, nextSum, targetSize);
        currentSubset.pop();

        // If exact zero delta found, break early
        if (bestDelta.isZero()) return;
      }
    }

    for (let size = 2; size <= maxSubsetSize; size++) {
      findSubset(0, [], new Decimal(0), size);
      if (bestSubset) {
        break; // Match found at the smallest subset size
      }
    }

    if (bestSubset) {
      const matchedSubset: typeof availableInvs = bestSubset;
      tx.matched = true;
      let invoiceTotal = new Decimal(0);

      matchedSubset.forEach((inv) => {
        inv.matched = true;
        invoiceTotal = invoiceTotal.plus(inv.amount);
      });

      const delta = tx.amount.minus(invoiceTotal);

      subsetMatches.push({
        transactionId: tx.id,
        invoiceIds: matchedSubset.map((inv) => inv.id),
        transactionAmount: tx.amountStr,
        invoiceTotal: formatQuantized(invoiceTotal, 2),
        delta: formatQuantized(delta, 2)
      });

      totalMatched = totalMatched.plus(tx.amount);
    }
  }

  // Unmatched items
  const unmatchedTransactions = txPool
    .filter((tx) => !tx.matched)
    .map((tx) => ({
      id: tx.id,
      date: tx.date,
      amount: tx.amountStr,
      reference: tx.reference
    }));

  const unmatchedInvoices = invPool
    .filter((inv) => !inv.matched)
    .map((inv) => ({
      id: inv.id,
      dueDate: inv.dueDate,
      openAmount: inv.amountStr,
      counterparty: inv.counterparty
    }));

  return {
    exactMatches,
    subsetMatches,
    unmatchedTransactions,
    unmatchedInvoices,
    totalMatchedAmount: formatQuantized(totalMatched, 2)
  };
}
