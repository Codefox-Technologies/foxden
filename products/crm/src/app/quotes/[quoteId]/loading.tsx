import { ArrowLeft, Printer } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { buttonClass } from "@brand/react/controls";
import { Loading, Skeleton } from "@brand/react/Skeleton";
import styles from "./quote.module.css";

/**
 * The quotation document, in outline.
 *
 * Nothing above `/quotes` has a `loading.tsx`, so opening a quote from a deal
 * held the deal page frozen for the whole read and then swapped the document in
 * (and a quote is usually opened in a new tab, where "frozen" is a blank one).
 *
 * The same desk, toolbar and sheet as the document, and the document's own
 * markup inside it: the words every quote prints ("Quotation", "Date", "For",
 * the column heads) are printed here too, and a bar sits on each line that is
 * the quote's own, so the letterhead's rule and the table land where they will
 * stay (Corwin). The outline it replaced was 40px short at the rule.
 */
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
