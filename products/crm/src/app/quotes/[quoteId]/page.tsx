import { Fragment } from "react";
import { notFound } from "next/navigation";
import { ArrowLeft, Download, Pencil } from "lucide-react";
import { buttonClass } from "@brand/react/controls";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { formatCentimes } from "@/common/money";
import { formatDate } from "@/components/ui";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { Popup } from "@/components/popup";
import { documentStatus, loadQuoteDocument, quoteColumns, trimPercent, trimQuantity } from "@/modules/proposals/quote-document";
import { features } from "@/config/env";
import { PrintButton } from "./print-button";
import { Toaster } from "@brand/react/Toaster";
import { SellerForm } from "./seller-form";
import { QuoteLayoutForm } from "./layout-form";
import { QuoteNumberingSetting } from "@/app/(crm)/card-setting";
import type { QuoteSection } from "@/modules/settings/quote-layout";
import styles from "./quote.module.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Quote" };

/**
 * The quote document: the plan's "a rendered PDF from a template", in two forms.
 *
 * This page is the first: the browser turns it into a PDF itself (Print, then
 * Save as PDF), through the print stylesheet below and in globals.css. The
 * second is Download PDF, made on the server by the suite's renderer
 * (`packages/renderer`, AGENTS.md "PDFs and printed documents") from the same
 * rows and the same stylesheet (`modules/proposals/quote-print.ts`). The button
 * is drawn only where the box runs one (`FENNEC_RENDERER_URL`); print stays
 * beside it either way.
 *
 * The ruling still holds: no Chromium in the app image. Putting it there was
 * ~300 MB on a `node:22-alpine` runner, a `playwright-core` devDependency
 * promoted to production, and a reversal of `modules/brand-kit/scrape.ts`'s
 * "nothing heavy in the app container". Chromium lives only in the renderer's
 * own container, on an internal network the app alone shares; Fennec sends it
 * one self-contained HTML page and gets a PDF back.
 *
 * It sits outside the `(crm)` route group on purpose: the root layout gives it
 * the brand fonts and tokens, and nothing gives it the app's navigation, so
 * what prints is the document and only the document. On screen it is an A4
 * sheet on the app's desk, under a toolbar that print leaves out; on paper
 * (`@page` in globals.css) it is the sheet alone, at the sheet's margins.
 *
 * It is the seller's document (Corwin): their logo where the brand has
 * one, no byline or lockup of ours, and its words from the message catalogue.
 * An admin changes the seller's lines and logo from the pencil beside them.
 */
export default async function QuoteDocumentPage({
  params,
}: {
  params: Promise<{ quoteId: string }>;
}) {
  const user = await requireUser();
  const t = await getTranslations("quoteDocument");
  const { quoteId } = await params;
  const doc = await loadQuoteDocument(db, quoteId);
  if (!doc) notFound();
  const { quote, taxLabel, sellerDetails, numbering, layout, context } = doc;
  const { rateOf, shows } = quoteColumns(doc);

  const customer = context?.companyName ?? "—";
  const attention = [context?.contactFirst, context?.contactLast].filter(Boolean).join(" ");
  // Every amount keeps its pence on the customer's copy, so a column of
  // figures lines up; the screens elsewhere drop a whole amount's ".00".
  const money = (centimes: string) => formatCentimes(centimes, quote.currency, { padCents: true });
  const status = documentStatus(quote.status);

  return (
    <div className={styles.desk}>
      <nav className={`no-print ${styles.toolbar}`}>
        <a href={`/deals/${quote.dealId}`} className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-accent-700">
          <ArrowLeft size={14} aria-hidden />
          {t("back")}
        </a>
        <span className="inline-flex items-center gap-2">
          {/* The team's layout (DEAL-08): which columns, which sections in what order, and the terms. */}
          {user.role === "admin" ? (
            <Popup label={t("layout.edit")} icon={<Pencil className="size-3.5" aria-hidden />} title={t("layout.title")} description={t("layout.description")}>
              <QuoteLayoutForm layout={layout} />
            </Popup>
          ) : null}
          {/* The suite renderer's PDF, made on the server; only where the box runs one (FENNEC_RENDERER_URL). */}
          {features.quotePdf() ? (
            <a href={`/quotes/${quote.id}/pdf`} download className={buttonClass({ variant: "secondary", size: "sm" })}>
              <Download className="size-4" aria-hidden />
              {t("pdf.download")}
            </a>
          ) : null}
          <PrintButton label={t("print")} />
        </span>
      </nav>

      <main className={`quote-doc ${styles.sheet}`}>
        <header className={styles.letterhead}>
          {/* No fallback name: a quote's deal always has a pipeline and the
              pipeline a brand (all NOT NULL), and a literal here would name
              the wrong seller on every other instance. */}
          <div className={styles.seller} data-seller="">
            {context?.brandLogo ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img className={styles.logo} src={context.brandLogo} alt={t("logoAlt", { name: context.brandName ?? "" })} />
            ) : null}
            {context?.brandName ? <p className={styles.sellerName}>{context.brandName}</p> : null}
            {sellerDetails ? <p className="whitespace-pre-line">{sellerDetails}</p> : null}
            {context?.brandEmail ? <p>{context.brandEmail}</p> : null}
            {user.role === "admin" && context?.brandId ? (
              <div className={`no-print ${styles.sellerEdit}`}>
                <Popup variant="icon" icon={<Pencil className="size-3.5" aria-hidden />} ariaLabel={t("seller.edit")} title={t("seller.title")} description={t("seller.description")}>
                  <SellerForm brandId={context.brandId} details={sellerDetails} logoUrl={context.brandLogo}
                    labels={{ details: t("seller.details"), detailsHint: t("seller.detailsHint"), logo: t("seller.logo"), logoHint: t("seller.logoHint"), save: t("seller.save"), saving: t("seller.saving") }} />
                </Popup>
              </div>
            ) : null}
          </div>
          <div className={styles.heading}>
            <h1>{t("title")}</h1>
            <dl className={styles.meta}>
              {quote.quoteNo !== null ? (
                <>
                  <dt>{t("number")}</dt>
                  <dd className="relative">
                    {/* The prefix stamped on the quote when it was made: a new prefix never reprints it. */}
                    {quote.quotePrefix}
                    {quote.quoteNo}
                    {/* Beside the number, outside its column, so the number stays flush with the date under it. */}
                    {user.role === "admin" ? (
                      <span className="no-print absolute top-1/2 left-full ml-1 -translate-y-1/2 text-left">
                        <QuoteNumberingSetting numbering={numbering} />
                      </span>
                    ) : null}
                  </dd>
                </>
              ) : null}
              <dt>{t("date")}</dt>
              <dd>{quote.quoteDate ? formatDate(quote.quoteDate) : "—"}</dd>
              {status ? (
                <>
                  <dt>{t("status")}</dt>
                  <dd>{status}</dd>
                </>
              ) : null}
            </dl>
          </div>
        </header>

        {/* Stacked on a phone, which is where an emailed quote gets read. On
            paper the sheet is wider than that, so they sit side by side. */}
        <section className={styles.parties}>
          <div>
            <h2 className={styles.label}>{t("for")}</h2>
            <p className={styles.strong}>{customer}</p>
            {attention ? <p>{t("attention", { name: attention })}</p> : null}
            {context?.contactEmail ? <p className={styles.soft}>{context.contactEmail}</p> : null}
            {context?.companyLocation ? <p className={styles.soft}>{context.companyLocation}</p> : null}
          </div>
          <div>
            <h2 className={styles.label}>{t("regarding")}</h2>
            <p className={styles.strong}>{quote.name}</p>
            {context?.dealTitle ? <p>{context.dealTitle}</p> : null}
            {quote.priceListName ? <p className={styles.soft}>{t("pricedFrom", { list: quote.priceListName })}</p> : null}
          </div>
        </section>

        {/* The sections in the team's order (DEAL-08); one left out of the layout is not printed. */}
        {layout.sections.map((section: QuoteSection) => {
          switch (section) {
            case "lines":
              return (
                <Fragment key={section}>
                  {quote.lines.length === 0 ? (
                    <p className={styles.empty}>{t("noLines")}</p>
                  ) : (
                    <>
                      {/* A five-column money table cannot shrink below its content, so on
                          a phone it scrolls sideways inside its box rather than pushing
                          the whole document over. On paper its head repeats on every
                          page and a line never splits across two. */}
                      <div className={styles.lines}>
                        <table>
                          <thead>
                            <tr>
                              <th>{t("description")}</th>
                              {shows("quantity") ? <th>{t("quantity")}</th> : null}
                              {shows("unitPrice") ? <th>{t("unitPrice")}</th> : null}
                              {shows("discount") ? <th>{t("discountShort")}</th> : null}
                              {shows("tax") ? <th>{taxLabel}</th> : null}
                              <th>{t("amount")}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {quote.lines.map((line) => (
                              <tr key={line.id}>
                                <td>
                                  {line.description}
                                  {line.unit ? <span className={styles.unit}> / {line.unit}</span> : null}
                                </td>
                                {shows("quantity") ? <td>{trimQuantity(line.quantity)}</td> : null}
                                {shows("unitPrice") ? <td>{money(line.unitPriceCentimes)}</td> : null}
                                {shows("discount") ? <td>{line.discountPct === "0.00" ? "—" : `${trimPercent(line.discountPct)}%`}</td> : null}
                                {shows("tax") ? <td>{`${rateOf(line.taxPct)}%`}</td> : null}
                                <td>{money(line.lineTotalCentimes)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      {/* Under the table rather than in its footer: Chrome repeats a
                          table's footer at the foot of every printed page, and a total
                          is said once, at the end. */}
                      <dl className={styles.totals} data-totals="">
                        <div>
                          <dt>{t("subtotal")}</dt>
                          <dd>{money(quote.subtotalCentimes)}</dd>
                        </div>
                        {quote.discountCentimes !== "0" ? (
                          <div>
                            <dt>{t("discount", { pct: trimPercent(quote.discountPct) })}</dt>
                            <dd>−{money(quote.discountCentimes)}</dd>
                          </div>
                        ) : null}
                        {quote.taxCentimes !== "0" ? (
                          <>
                            <div>
                              <dt>{t("net")}</dt>
                              <dd>{money(quote.totalCentimes)}</dd>
                            </div>
                            {/* One row per rate the lines carry: a single one while they share the quote's (DEAL-13). */}
                            {quote.taxes.map((tax) => (
                              <div key={tax.pct}>
                                <dt>
                                  {taxLabel} {trimPercent(tax.pct)}%
                                </dt>
                                <dd>{money(tax.taxCentimes)}</dd>
                              </div>
                            ))}
                          </>
                        ) : null}
                        <div className={styles.grand}>
                          <dt>{t("total")}</dt>
                          <dd>{money(quote.grandTotalCentimes)}</dd>
                        </div>
                      </dl>
                    </>
                  )}
                </Fragment>
              );
            case "notes":
              return quote.notes ? (
                <section key={section} className={styles.notes}>
                  <h2 className={styles.label}>{t("notes")}</h2>
                  <p>{quote.notes}</p>
                </section>
              ) : null;
            case "terms":
              return layout.terms ? (
                <section key={section} className={styles.notes}>
                  <h2 className={styles.label}>{t("terms")}</h2>
                  <p>{layout.terms}</p>
                </section>
              ) : null;
            case "signature":
              return (
                <section key={section} className={styles.signature}>
                  <h2 className={styles.label}>{context?.companyName ? t("accepted", { name: context.companyName }) : t("acceptedPlain")}</h2>
                  <dl>
                    <div><dt>{t("signName")}</dt><dd /></div>
                    <div><dt>{t("signSignature")}</dt><dd /></div>
                    <div><dt>{t("signDate")}</dt><dd /></div>
                  </dl>
                </section>
              );
          }
        })}

        <footer className={styles.foot}>
          <span>{t("allAmounts", { currency: quote.currency, date: quote.quoteDate ? formatDate(quote.quoteDate) : t("dateAbove") })}</span>
        </footer>
      </main>
      {/* The quote sits outside the CRM layout, so its layout and seller dialogs answer here. */}
      <div className="no-print">
        <Toaster placement="top" />
      </div>
    </div>
  );
}
