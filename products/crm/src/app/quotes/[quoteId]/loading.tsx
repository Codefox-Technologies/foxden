import { ArrowLeft, Printer } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { buttonClass } from "@brand/react/controls";
import { Loading, Skeleton } from "@brand/react/Skeleton";
import styles from "./quote.module.css";

/** The document's own markup, with the words every quote prints, so nothing moves when it lands. */
function Line({ width, className }: { width: number | string; className?: string }) {
  return (
    <p className={className}>
      <Skeleton width={width} height={10} style={{ display: "inline-block", verticalAlign: "middle", maxWidth: "100%" }} />
    </p>
  );
}

export default async function QuoteLoading() {
  const t = await getTranslations("quoteDocument");
  return (
    <Loading>
      <div className={styles.desk}>
        <div className={styles.toolbar}>
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <ArrowLeft size={14} aria-hidden />
            {t("back")}
          </span>
          <span className={buttonClass({ variant: "primary", size: "sm" })} aria-hidden>
            <Printer className="size-4" aria-hidden />
            {t("print")}
          </span>
        </div>
        <main className={styles.sheet}>
          <header className={styles.letterhead}>
            <div className={styles.seller}>
              <Line className={styles.sellerName} width={120} />
              <Line width={160} />
            </div>
            <div className={styles.heading}>
              <h1>{t("title")}</h1>
              <dl className={styles.meta}>
                {[t("number"), t("date"), t("status")].map((label) => (
                  <div key={label} className="contents">
                    <dt>{label}</dt>
                    <dd>
                      <Skeleton width={64} height={10} style={{ display: "inline-block", verticalAlign: "middle" }} />
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          </header>

          <section className={styles.parties}>
            {[t("for"), t("regarding")].map((label) => (
              <div key={label}>
                <h2 className={styles.label}>{label}</h2>
                <Line className={styles.strong} width={168} />
                <Line width={136} />
                <Line className={styles.soft} width={152} />
              </div>
            ))}
          </section>

          <div className={styles.lines}>
            <table>
              <thead>
                <tr>
                  <th>{t("description")}</th>
                  <th>{t("quantity")}</th>
                  <th>{t("unitPrice")}</th>
                  <th>{t("discountShort")}</th>
                  <th>{t("amount")}</th>
                </tr>
              </thead>
              <tbody>
                {["70%", "55%", "62%", "48%"].map((width, i) => (
                  <tr key={i}>
                    {[width, 24, 72, 24, 72].map((w, j) => (
                      <td key={j}>
                        <Skeleton width={w} height={10} style={{ display: "inline-block", verticalAlign: "middle" }} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </main>
      </div>
    </Loading>
  );
}
