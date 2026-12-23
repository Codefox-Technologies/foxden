import type { Paper } from "@/lib/db/schema";

/**
 * Offered whenever Admin is connected, even before the company has a paper there, so a save that changes
 * something else never pins A4.
 */
export function paperChoice({ paper, companyPaper, connected }: { paper: Paper | null; companyPaper: Paper | null; connected: boolean }): { companyLabel: string | null; selected: Paper | "" } {
  if (!connected) return { companyLabel: null, selected: paper ?? "A4" };
  const words = companyPaper === "Letter" ? "US Letter" : companyPaper;
  return { companyLabel: words ? `Company's (${words})` : "Company's (A4 until set in Foxden Admin)", selected: paper ?? "" };
}
