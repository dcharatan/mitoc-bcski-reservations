import { formatDate, type DateRange } from "./dates.ts";

/**
 * Deposits are covered by "frequent flyer" checks, which MITOC keeps on file for
 * a year. Renters without any that outlast the rental have to bring checks.
 */
export function depositWarning(checksExpire: string | null, hold: DateRange, deposit: number): string | null {
  if (checksExpire !== null && checksExpire > hold.end) return null;
  const reason =
    checksExpire === null
      ? "You don't have frequent flyer checks on file."
      : `Your frequent flyer checks expire ${formatDate(checksExpire)}, ${checksExpire.slice(0, 4)}, which doesn't cover this whole rental.`;
  const amount = deposit > 0 ? `$${deposit.toLocaleString("en-US")} ` : "";
  return `${reason} You will need to bring personal checks to cover the ${amount}deposit when you pick up the gear.`;
}
