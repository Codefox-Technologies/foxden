import { Fragment, type CSSProperties } from "react";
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
import { quoteLook } from "@/modules/proposals/quote-brand";
import { workspaceAdminUrl } from "@/modules/access/workspace-profile";
import { resolvePrintBrand } from "@codefox/shared/render/brand";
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
 * Two forms: the browser prints this page (the print stylesheet below and in globals.css), and Download
 * PDF is made by the suite's renderer from the same rows and stylesheet
 * (`modules/proposals/quote-print.ts`), drawn only where the box runs one (`FENNEC_RENDERER_URL`). No
 * Chromium in the app image.
 * Outside the `(crm)` route group on purpose, so only the document prints. It is the seller's document:
 * their logo, nothing of ours.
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
  // The seller's brand over the company's from Admin, as the PDF wears it
  // (`modules/proposals/quote-brand.ts`).
  const look = await quoteLook(db, context);
  const logoUrl = look.sellerLogoUrl ?? look.companyLogoUrl;
  const accent = resolvePrintBrand({ organisationName: "", accent: look.accent }).accent;
  const adminUrl = look.companyLogoUrl || look.accent || look.paper ? workspaceAdminUrl() : null;
  const { rateOf, shows } = quoteColumns(doc);

  const customer = context?.companyName ?? "—";
  const attention = [context?.contactFirst, context?.contactLast].filter(Boolean).join(" ");
  // Every amount keeps its pence on the customer's copy, so a column of figures lines up.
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
          {user.role === "admin" ? (
            <Popup label={t("layout.edit")} icon={<Pencil className="size-3.5" aria-hidden />} title={t("layout.title")} description={t("layout.description")}>
              <QuoteLayoutForm layout={layout} />
            </Popup>
          ) : null}
          {/* Only where the box runs a renderer (FENNEC_RENDERER_URL). */}
          {features.quotePdf() ? (
            <a href={`/quotes/${quote.id}/pdf`} download className={buttonClass({ variant: "secondary", size: "sm" })}>
              <Download className="size-4" aria-hidden />
              {t("pdf.download")}
            </a>
          ) : null}
          <PrintButton label={t("print")} />
        </span>
      </nav>

      <main className={`quote-doc ${styles.sheet}`} style={accent ? ({ "--brand-accent": accent } as CSSProperties) : undefined}>
        <header className={styles.letterhead}>
          {/*
           * No fallback name: a deal always has a pipeline and the pipeline a brand (all NOT NULL), and a literal
           * would name the wrong seller.
           */}
          <div className={styles.seller} data-seller="">
            {logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img className={styles.logo} src={logoUrl} alt={t("logoAlt", { name: look.name ?? "" })} />
            ) : null}
            {look.name ? <p className={styles.sellerName}>{look.name}</p> : null}
            {sellerDetails ? <p className="whitespace-pre-line">{sellerDetails}</p> : null}
            {context?.brandEmail ? <p>{context.brandEmail}</p> : null}
            {user.role === "admin" && context?.brandId ? (
              <div className={`no-print ${styles.sellerEdit}`}>
                <Popup variant="icon" icon={<Pencil className="size-3.5" aria-hidden />} ariaLabel={t("seller.edit")} title={t("seller.title")} description={t("seller.description")}>
                  <SellerForm brandId={context.brandId} details={sellerDetails} logoUrl={context.brandLogo}
                    labels={{ details: t("seller.details"), detailsHint: t("seller.detailsHint"), logo: t("seller.logo"), logoHint: t("seller.logoHint"), save: t("seller.save"), saving: t("seller.saving") }} />
                  {adminUrl ? (
                    <p className="fx-hint mt-3">
                      {t("seller.companyLogo")} <a className="fx-link" href={adminUrl}>{t("seller.setInAdmin")}</a>
                    </p>
                  ) : null}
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

        {/* A section left out of the layout is not printed. */}
        {layout.sections.map((section: QuoteSection) => {
          switch (section) {
            case "lines":
              return (
                <Fragment key={section}>
                  {quote.lines.length === 0 ? (
                    <p className={styles.empty}>{t("noLines")}</p>
                  ) : (
                    <>
                      {/*
                       * The money table cannot shrink below its content, so on a phone it scrolls sideways inside its box. On
                       * paper its head repeats and a line never splits across two pages.
                       */}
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

                      {/* Under the table rather than in its footer: Chrome repeats a table's footer on every printed page. */}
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
      {/* The quote sits outside the CRM layout, so its dialogs answer here. */}
      <div className="no-print">
        <Toaster placement="top" />
      </div>
    </div>
  );
}
