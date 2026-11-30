import { Decimal, toDecimal, formatQuantized, quantize, RoundingMode } from "./decimal.js";

export type FinancialOperation = "IRR" | "XIRR" | "AMORTIZATION" | "FX_CONVERT" | "PRORATE";

export interface IrrParams {
  cashflows: Array<string | number>;
  guess?: string | number;
  frequency?: number; // e.g. 12 for monthly, 1 for annual
  maxIterations?: number;
  tolerance?: string | number;
}

export interface XirrCashflow {
  amount: string | number;
  date: string;
}

export interface XirrParams {
  cashflows: XirrCashflow[];
  guess?: string | number;
  maxIterations?: number;
  tolerance?: string | number;
}

export interface AmortizationParams {
  principal: string | number;
  annualRatePercent: string | number;
  periods: number;
  paymentFrequency?: "MONTHLY" | "QUARTERLY" | "SEMI_ANNUAL" | "ANNUAL";
  roundingMode?: RoundingMode;
}

export interface FxConvertParams {
  amount: string | number;
  rate: string | number;
  spreadBps?: string | number;
  direction?: "BUY" | "SELL" | "BASE_TO_QUOTE" | "QUOTE_TO_BASE";
  decimals?: number;
}

export interface ProrateParams {
  fullPeriodAmount: string | number;
  periodStartDate: string;
  periodEndDate: string;
  effectiveDate: string;
  mode?: "REMAINING_PERIOD" | "ELAPSED_PERIOD";
  decimals?: number;
}

export interface CalculatorExecutionResult {
  valid: true;
  operation: FinancialOperation;
  result: Record<string, any>;
  schedule?: any[];
}

/**
 * Solves Periodic Internal Rate of Return (IRR) via Decimal Newton-Raphson with bisection fallback.
 */
export function calculateIrr(params: IrrParams): {
  irrPeriodic: string;
  irrPeriodicPercent: string;
  irrAnnualized?: string;
  irrAnnualizedPercent?: string;
  iterations: number;
  npvAtSolution: string;
} {
  const cfs = (params.cashflows || []).map((c, i) => toDecimal(c, `cashflows[${i}]`));
  if (cfs.length < 2) {
    throw new Error("IRR requires at least 2 cash flows");
  }

  const hasPositive = cfs.some((c) => c.greaterThan(0));
  const hasNegative = cfs.some((c) => c.lessThan(0));
  if (!hasPositive || !hasNegative) {
    throw new Error("IRR cash flows must contain at least one positive and one negative amount");
  }

  const maxIter = params.maxIterations ?? 100;
  const tol = toDecimal(params.tolerance ?? "1e-12", "tolerance");
  let r = toDecimal(params.guess ?? "0.1", "guess");

  let iter = 0;
  let converged = false;

  for (iter = 0; iter < maxIter; iter++) {
    // Check if r <= -1
    if (r.lessThanOrEqualTo(-1)) {
      r = new Decimal("-0.999");
    }

    // NPV(r) = sum( c_t / (1 + r)^t )
    // dNPV/dr = sum( -t * c_t / (1 + r)^(t+1) )
    let npv = new Decimal(0);
    let dNpv = new Decimal(0);
    const onePlusR = Decimal.add(1, r);

    for (let t = 0; t < cfs.length; t++) {
      const denom = onePlusR.pow(t);
      npv = npv.plus(cfs[t].dividedBy(denom));

      if (t > 0) {
        const denomDeriv = onePlusR.pow(t + 1);
        const termDeriv = new Decimal(-t).times(cfs[t]).dividedBy(denomDeriv);
        dNpv = dNpv.plus(termDeriv);
      }
    }

    if (npv.abs().lessThan(tol)) {
      converged = true;
      break;
    }

    if (dNpv.abs().lessThan("1e-14")) {
      // Perturb r to escape flat derivative
      r = r.plus(0.01);
      continue;
    }

    const step = npv.dividedBy(dNpv);
    r = r.minus(step);

    if (step.abs().lessThan(tol)) {
      converged = true;
      break;
    }
  }

  if (!converged) {
    // Bisection safeguard across [-0.99, 10.0]
    let low = new Decimal("-0.99");
    let high = new Decimal("10.0");
    const npvAt = (rate: Decimal) => {
      let sum = new Decimal(0);
      const op = Decimal.add(1, rate);
      for (let t = 0; t < cfs.length; t++) {
        sum = sum.plus(cfs[t].dividedBy(op.pow(t)));
      }
      return sum;
    };

    let fLow = npvAt(low);
    let fHigh = npvAt(high);

    if (fLow.times(fHigh).lessThanOrEqualTo(0)) {
      for (let b = 0; b < 100; b++) {
        const mid = low.plus(high).dividedBy(2);
        const fMid = npvAt(mid);
        if (fMid.abs().lessThan(tol) || high.minus(low).abs().lessThan(tol)) {
          r = mid;
          converged = true;
          break;
        }
        if (fLow.times(fMid).lessThanOrEqualTo(0)) {
          high = mid;
          fHigh = fMid;
        } else {
          low = mid;
          fLow = fMid;
        }
      }
    }
  }

  // Final NPV check
  let finalNpv = new Decimal(0);
  const onePlusR = Decimal.add(1, r);
  for (let t = 0; t < cfs.length; t++) {
    finalNpv = finalNpv.plus(cfs[t].dividedBy(onePlusR.pow(t)));
  }

  const irrPeriodicStr = r.toFixed(8);
  const irrPeriodicPercent = r.times(100).toFixed(6) + "%";

  const result: any = {
    irrPeriodic: irrPeriodicStr,
    irrPeriodicPercent,
    iterations: iter,
    npvAtSolution: finalNpv.toFixed(10)
  };

  if (params.frequency && params.frequency > 0) {
    // Annualized IRR = (1 + r)^freq - 1
    const freq = params.frequency;
    const annRate = onePlusR.pow(freq).minus(1);
    result.irrAnnualized = annRate.toFixed(8);
    result.irrAnnualizedPercent = annRate.times(100).toFixed(6) + "%";
  }

  return result;
}

/**
 * Solves Exact Date-Based Internal Rate of Return (XIRR) via Decimal Newton-Raphson.
 */
export function calculateXirr(params: XirrParams): {
  xirr: string;
  xirrPercent: string;
  iterations: number;
  npvAtSolution: string;
} {
  if (!params.cashflows || params.cashflows.length < 2) {
    throw new Error("XIRR requires at least 2 cash flows with valid ISO dates");
  }

  const parsed = params.cashflows.map((item, idx) => {
    const amt = toDecimal(item.amount, `cashflows[${idx}].amount`);
    const timeMs = Date.parse(item.date);
    if (isNaN(timeMs)) {
      throw new Error(`Invalid date format for cashflows[${idx}].date: "${item.date}"`);
    }
    return {
      amount: amt,
      date: item.date,
      timeMs
    };
  });

  // Sort by date ascending
  parsed.sort((a, b) => a.timeMs - b.timeMs);

  const hasPos = parsed.some((p) => p.amount.greaterThan(0));
  const hasNeg = parsed.some((p) => p.amount.lessThan(0));
  if (!hasPos || !hasNeg) {
    throw new Error("XIRR requires at least one positive and one negative cash flow");
  }

  const minTime = parsed[0].timeMs;
  const items = parsed.map((p) => {
    const days = new Decimal(p.timeMs - minTime).dividedBy(86400000);
    const years = days.dividedBy(365);
    return {
      amount: p.amount,
      years
    };
  });

  const maxIter = params.maxIterations ?? 100;
  const tol = toDecimal(params.tolerance ?? "1e-11", "tolerance");
  let r = toDecimal(params.guess ?? "0.1", "guess");

  let iter = 0;
  let converged = false;

  for (iter = 0; iter < maxIter; iter++) {
    if (r.lessThanOrEqualTo(-1)) {
      r = new Decimal("-0.999");
    }

    let npv = new Decimal(0);
    let dNpv = new Decimal(0);
    const onePlusR = Decimal.add(1, r);

    for (let i = 0; i < items.length; i++) {
      const { amount, years } = items[i];
      // denom = (1 + r)^years
      // d(denom^-1)/dr = -years * (1 + r)^(-years - 1)
      const denom = onePlusR.pow(years);
      npv = npv.plus(amount.dividedBy(denom));

      if (!years.isZero()) {
        const denomDeriv = onePlusR.pow(years.plus(1));
        const termDeriv = years.negated().times(amount).dividedBy(denomDeriv);
        dNpv = dNpv.plus(termDeriv);
      }
    }

    if (npv.abs().lessThan(tol)) {
      converged = true;
      break;
    }

    if (dNpv.abs().lessThan("1e-14")) {
      r = r.plus(0.01);
      continue;
    }

    const step = npv.dividedBy(dNpv);
    r = r.minus(step);

    if (step.abs().lessThan(tol)) {
      converged = true;
      break;
    }
  }

  if (!converged) {
    // Bisection safeguard across [-0.99, 10.0]
    let low = new Decimal("-0.99");
    let high = new Decimal("10.0");
    const npvAt = (rate: Decimal) => {
      let sum = new Decimal(0);
      const op = Decimal.add(1, rate);
      for (const item of items) {
        sum = sum.plus(item.amount.dividedBy(op.pow(item.years)));
      }
      return sum;
    };

    let fLow = npvAt(low);
    let fHigh = npvAt(high);

    if (fLow.times(fHigh).lessThanOrEqualTo(0)) {
      for (let b = 0; b < 100; b++) {
        const mid = low.plus(high).dividedBy(2);
        const fMid = npvAt(mid);
        if (fMid.abs().lessThan(tol) || high.minus(low).abs().lessThan(tol)) {
          r = mid;
          converged = true;
          break;
        }
        if (fLow.times(fMid).lessThanOrEqualTo(0)) {
          high = mid;
          fHigh = fMid;
        } else {
          low = mid;
          fLow = fMid;
        }
      }
    }
  }

  let finalNpv = new Decimal(0);
  const onePlusR = Decimal.add(1, r);
  for (const item of items) {
    finalNpv = finalNpv.plus(item.amount.dividedBy(onePlusR.pow(item.years)));
  }

  return {
    xirr: r.toFixed(8),
    xirrPercent: r.times(100).toFixed(6) + "%",
    iterations: iter,
    npvAtSolution: finalNpv.toFixed(10)
  };
}

/**
 * Calculates exact loan/lease amortization schedule with final-cent drift elimination.
 */
export function calculateAmortization(params: AmortizationParams): {
  payment: string;
  totalPrincipal: string;
  totalInterest: string;
  totalPaid: string;
  periods: number;
  frequency: string;
  schedule: Array<{
    period: number;
    beginningBalance: string;
    payment: string;
    principal: string;
    interest: string;
    endingBalance: string;
  }>;
} {
  const principal = toDecimal(params.principal, "principal");
  if (principal.lessThanOrEqualTo(0)) {
    throw new Error("Principal must be greater than zero");
  }

  const periods = Math.round(Number(params.periods));
  if (periods < 1 || !Number.isFinite(periods)) {
    throw new Error("Periods must be an integer greater than or equal to 1");
  }

  const annualRatePercent = toDecimal(params.annualRatePercent, "annualRatePercent");
  if (annualRatePercent.lessThan(0)) {
    throw new Error("Annual interest rate cannot be negative");
  }

  const freq = params.paymentFrequency ?? "MONTHLY";
  const roundingMode: RoundingMode = params.roundingMode ?? "HALF_UP";

  let periodsPerYear = 12;
  if (freq === "ANNUAL") periodsPerYear = 1;
  else if (freq === "SEMI_ANNUAL") periodsPerYear = 2;
  else if (freq === "QUARTERLY") periodsPerYear = 4;

  const periodicRate = annualRatePercent.dividedBy(100).dividedBy(periodsPerYear);

  let pmtRaw: Decimal;
  if (periodicRate.isZero()) {
    pmtRaw = principal.dividedBy(periods);
  } else {
    // PMT = P * r * (1 + r)^n / ((1 + r)^n - 1)
    const factor = Decimal.add(1, periodicRate).pow(periods);
    pmtRaw = principal.times(periodicRate).times(factor).dividedBy(factor.minus(1));
  }

  const pmtStandard = quantize(pmtRaw, 2, roundingMode);

  let currentBalance = quantize(principal, 2, roundingMode);
  let totalInterest = new Decimal(0);
  let totalPrincipalPaid = new Decimal(0);

  const schedule: Array<{
    period: number;
    beginningBalance: string;
    payment: string;
    principal: string;
    interest: string;
    endingBalance: string;
  }> = [];

  for (let p = 1; p <= periods; p++) {
    const beginningBalance = currentBalance;
    const interestRaw = beginningBalance.times(periodicRate);
    const interest = quantize(interestRaw, 2, roundingMode);

    let principalPart: Decimal;
    let paymentForPeriod: Decimal;
    let endingBalance: Decimal;

    if (p === periods) {
      // Final period: principalPart is EXACT balance to eliminate any accumulated rounding drift
      principalPart = beginningBalance;
      paymentForPeriod = principalPart.plus(interest);
      endingBalance = new Decimal(0);
    } else {
      principalPart = pmtStandard.minus(interest);
      // Ensure principal part doesn't exceed current balance
      if (principalPart.greaterThan(beginningBalance)) {
        principalPart = beginningBalance;
      }
      paymentForPeriod = principalPart.plus(interest);
      endingBalance = beginningBalance.minus(principalPart);
    }

    currentBalance = endingBalance;
    totalInterest = totalInterest.plus(interest);
    totalPrincipalPaid = totalPrincipalPaid.plus(principalPart);

    schedule.push({
      period: p,
      beginningBalance: formatQuantized(beginningBalance, 2, roundingMode),
      payment: formatQuantized(paymentForPeriod, 2, roundingMode),
      principal: formatQuantized(principalPart, 2, roundingMode),
      interest: formatQuantized(interest, 2, roundingMode),
      endingBalance: formatQuantized(endingBalance, 2, roundingMode)
    });
  }

  const totalPaid = totalPrincipalPaid.plus(totalInterest);

  return {
    payment: formatQuantized(pmtStandard, 2, roundingMode),
    totalPrincipal: formatQuantized(totalPrincipalPaid, 2, roundingMode),
    totalInterest: formatQuantized(totalInterest, 2, roundingMode),
    totalPaid: formatQuantized(totalPaid, 2, roundingMode),
    periods,
    frequency: freq,
    schedule
  };
}

/**
 * Foreign exchange conversion with basis points spread.
 */
export function calculateFxConvert(params: FxConvertParams): {
  amount: string;
  midRate: string;
  effectiveRate: string;
  spreadBps: string;
  direction: string;
  convertedAmount: string;
  midConvertedAmount: string;
  spreadCost: string;
} {
  const decimals = params.decimals ?? 4;
  const amount = toDecimal(params.amount, "amount");
  const rate = toDecimal(params.rate, "rate");
  const spreadBps = toDecimal(params.spreadBps ?? "0", "spreadBps");
  const direction = (params.direction ?? "BUY").toUpperCase();

  if (amount.lessThan(0)) {
    throw new Error("FX conversion amount cannot be negative");
  }
  if (rate.lessThanOrEqualTo(0)) {
    throw new Error("FX rate must be greater than zero");
  }

  // 1 bps = 0.0001
  const spreadFraction = spreadBps.dividedBy(10000);

  let effectiveRate: Decimal;
  if (direction === "BUY" || direction === "BASE_TO_QUOTE") {
    // Buying quote currency with base currency: client pays spread on top of mid rate
    effectiveRate = rate.times(Decimal.add(1, spreadFraction));
  } else {
    // Selling quote currency: client receives mid rate minus spread
    effectiveRate = rate.times(Decimal.sub(1, spreadFraction));
  }

  const midConverted = amount.times(rate);
  const convertedAmount = amount.times(effectiveRate);
  const spreadCost = convertedAmount.minus(midConverted).abs();

  return {
    amount: formatQuantized(amount, 2),
    midRate: rate.toFixed(6),
    effectiveRate: effectiveRate.toFixed(6),
    spreadBps: spreadBps.toString(),
    direction,
    convertedAmount: formatQuantized(convertedAmount, decimals),
    midConvertedAmount: formatQuantized(midConverted, decimals),
    spreadCost: formatQuantized(spreadCost, decimals)
  };
}

/**
 * Subscription billing split and proration calculation.
 */
export function calculateProrate(params: ProrateParams): {
  fullPeriodAmount: string;
  periodStartDate: string;
  periodEndDate: string;
  effectiveDate: string;
  totalDays: number;
  activeDays: number;
  prorationRatio: string;
  proratedAmount: string;
  unearnedAmount: string;
  mode: string;
} {
  const decimals = params.decimals ?? 2;
  const fullAmount = toDecimal(params.fullPeriodAmount, "fullPeriodAmount");

  const startMs = Date.parse(params.periodStartDate);
  const endMs = Date.parse(params.periodEndDate);
  const effMs = Date.parse(params.effectiveDate);

  if (isNaN(startMs) || isNaN(endMs) || isNaN(effMs)) {
    throw new Error("Invalid ISO date format in periodStartDate, periodEndDate, or effectiveDate");
  }

  if (endMs <= startMs) {
    throw new Error("periodEndDate must be after periodStartDate");
  }

  if (effMs < startMs || effMs > endMs) {
    throw new Error("effectiveDate must fall within the range [periodStartDate, periodEndDate]");
  }

  const msPerDay = 86400000;
  // Standard billing cycle day count: end - start
  const totalDays = Math.round((endMs - startMs) / msPerDay);
  if (totalDays <= 0) {
    throw new Error("Total days in billing cycle must be greater than zero");
  }

  const mode = params.mode ?? "REMAINING_PERIOD";
  let activeDays: number;

  if (mode === "REMAINING_PERIOD") {
    // Customer pays for remaining days from effectiveDate to periodEndDate
    activeDays = Math.round((endMs - effMs) / msPerDay);
  } else {
    // Customer pays for elapsed days from periodStartDate to effectiveDate
    activeDays = Math.round((effMs - startMs) / msPerDay);
  }

  const ratio = new Decimal(activeDays).dividedBy(new Decimal(totalDays));
  const proratedAmount = quantize(fullAmount.times(ratio), decimals);
  const unearnedAmount = quantize(fullAmount.minus(proratedAmount), decimals);

  return {
    fullPeriodAmount: formatQuantized(fullAmount, decimals),
    periodStartDate: params.periodStartDate,
    periodEndDate: params.periodEndDate,
    effectiveDate: params.effectiveDate,
    totalDays,
    activeDays,
    prorationRatio: ratio.toFixed(8),
    proratedAmount: formatQuantized(proratedAmount, decimals),
    unearnedAmount: formatQuantized(unearnedAmount, decimals),
    mode
  };
}

export function executeFinancialCalculation(
  operation: FinancialOperation,
  params: Record<string, any>
): CalculatorExecutionResult {
  switch (operation) {
    case "IRR": {
      const result = calculateIrr(params as IrrParams);
      return { valid: true, operation, result };
    }
    case "XIRR": {
      const result = calculateXirr(params as XirrParams);
      return { valid: true, operation, result };
    }
    case "AMORTIZATION": {
      const { schedule, ...summary } = calculateAmortization(params as AmortizationParams);
      return { valid: true, operation, result: summary, schedule };
    }
    case "FX_CONVERT": {
      const result = calculateFxConvert(params as FxConvertParams);
      return { valid: true, operation, result };
    }
    case "PRORATE": {
      const result = calculateProrate(params as ProrateParams);
      return { valid: true, operation, result };
    }
    default:
      throw new Error(`Unsupported financial operation: ${operation}`);
  }
}
