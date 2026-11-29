import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ArrowLeft } from "lucide-react";
import { hiddenNow } from "./page-switch";

/**
 * Reports is one place (Dorian: "a page to configure or generate
 * reports"): its home lists the reports, and a report is a dashboard, so a
 * report's page leads back there. Old links to /dashboard still open.
 */
export async function ReportingNav({ active }: { active: "reports" | "dashboard" }) {
  if (active === "reports") return null;
  const [hidden, t] = await Promise.all([hiddenNow(), getTranslations("nav")]);
  if (hidden.has("reports")) return null;
  // Under den canon v9 it is the top of the page's head band, on the same wash (globals.css).
  return <nav aria-label={t("reports")} className="fennec-band-lead mb-3">
    <div className="mx-auto w-full max-w-[1360px]">
      <Link href="/reports" className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground">
        <ArrowLeft size={14} aria-hidden />
        {t("reports")}
      </Link>
    </div>
  </nav>;
}
