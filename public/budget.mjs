import { formatAmount } from "./report.mjs";

export const departments = ["Marketing", "Operations"];
export const amountError = "Enter a whole IDR amount of zero or more";

// Validate the original decimal digits before converting to a JS number.
// Even JSON numbers can round a fractional amount into a safe integer.
export function parseLimit(text) {
  if (typeof text !== "string" || !/^\d+$/.test(text)) return null;
  const amount = Number(text);
  return Number.isSafeInteger(amount) ? amount : null;
}

export function departmentBudget(report, department, limit) {
  const actual =
    report.departments.find((item) => item.name === department)?.total ?? 0;
  if (limit === null) return { actual, over: false, variance: "No limit set" };
  const over = actual > limit;
  const difference = formatAmount(Math.abs(limit - actual));
  return {
    actual,
    over,
    variance: `${difference} ${over ? "over budget" : "remaining"}`,
  };
}
