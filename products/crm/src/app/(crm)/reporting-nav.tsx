import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ArrowLeft } from "lucide-react";
import { hiddenNow } from "./page-switch";

export async function ReportingNav() {
  const [hidden, t] = await Promise.all([hiddenNow(), getTranslations("nav")]);
  if (hidden.has("reports")) return null;
  return <nav aria-label={t("reports")} className="fennec-band-lead mb-3">
    <div className="mx-auto w-full max-w-[1360px]">
      <Link href="/reports" className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground">
        <ArrowLeft size={14} aria-hidden />
        {t("reports")}
      </Link>
    </div>
  </nav>;
}
