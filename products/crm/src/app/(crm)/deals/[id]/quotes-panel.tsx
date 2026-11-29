"use client";

import { useRef } from "react";
import { useTranslations } from "next-intl";
import { ChevronRight, ExternalLink, Paperclip, Plus } from "lucide-react";
import { formatCentimes } from "@/common/money";
import { InlineEdit } from "@/components/inline-edit";
import { Badge, type BadgeTone, cx, formatDate } from "@/components/ui";
import type { QuoteRow } from "@/modules/proposals/quotes";
import {
  addBundleToQuoteAction,
  addQuoteLineAction,
  createQuoteAction,
  patchQuoteFieldAction,
  patchQuoteLineFieldAction,
  removeProposalAction,
  removeQuoteLineAction,
} from "../quote-actions";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { Select } from "@brand/react/controls";
import { confirmOptions } from "@brand/react/overlay";
import { RowActions } from "@brand/react/RowActions";
import { Popup } from "@/components/popup";
import { DateField } from "@/components/fields";
import { ModalFooter } from "@/components/modal";
import { RecordCard } from "@/components/record/parts";
import { ProposalForm } from "./proposal-form";

interface QuotePriceListOption {
  id: string;
  name: string;
  currency: string;
  isDefault: boolean;
}

interface QuoteProductOption {
  productId: string;
  name: string;
  sku: string | null;
  unitPriceCentimes: string;
}

interface QuoteBundleOption {
  id: string;
  name: string;
}

const STATUS_TONE: Record<string, BadgeTone> = { draft: "outline", sent: "accent", accepted: "good", rejected: "serious" };

/** Centimes back to the decimal string the inline editor and the action speak. */
function centimesToAmount(centimes: string): string {
  const negative = centimes.startsWith("-");
  const digits = (negative ? centimes.slice(1) : centimes).padStart(3, "0");
  return `${negative ? "-" : ""}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

/**
 * Quotes on an opportunity: "the deal page shows quote one and quote two with
 * their statuses". Each quote is one row with its number, name, status, date
 * and total; it opens to its lines, which edit in place. A new quote, a line, a
 * bundle and an attached document each open in a dialog.
 *
 * Uploaded documents (a proposal with no lines) are listed under the quotes.
 * They are the same table; a number and a set of lines is what makes one a
 * quote.
 */
export function QuotesPanel({
  dealId,
  quotes,
  priceLists,
  productsByList,
  bundles,
  statuses,
  locale,
  taxLabel,
  dealCurrency,
  today,
}: {
  dealId: string;
  /** The deal's own currency: a new quote starts on a price list billed in it. */
  dealCurrency: string;
  quotes: QuoteRow[];
  /** What this instance calls the tax — settings, read live. */
  taxLabel: string;
  priceLists: QuotePriceListOption[];
  productsByList: Record<string, QuoteProductOption[]>;
  bundles: QuoteBundleOption[];
  statuses: string[];
  /** The page's locale, so an uploaded document's date reads as it always did. */
  locale: string;
  /** The business day today, the attached document's default date. */
  today: string;
}) {
  const t = useTranslations("proposals");
  const tq = useTranslations("deals.page.quotes");
  const built = quotes.filter((q) => q.quoteNo !== null);
  const uploaded = quotes.filter((q) => q.quoteNo === null);
  // The newest quote opens; the others stay one line each until asked for.
  const newest = built.reduce<QuoteRow | null>((a, q) => (a && (a.quoteNo ?? 0) > (q.quoteNo ?? 0) ? a : q), null);

  return (
    <RecordCard
      id="quotes"
      title={t("card.title")}
      head={
        <>
          <Popup
            label={tq("attach")}
            icon={<Paperclip className="size-3.5" aria-hidden />}
            title={t("card.attachExisting")}
            description={tq("attachHint")}
            dialogSize="lg"
          >
            <ProposalForm dealId={dealId} today={today} />
          </Popup>
          <Popup
            label={t("card.newQuote")}
            icon={<Plus className="size-3.5" aria-hidden />}
            title={t("card.newQuote")}
            description={tq("newHint")}
          >
            <NewQuoteForm dealId={dealId} dealCurrency={dealCurrency} priceLists={priceLists} />
          </Popup>
        </>
      }
    >

      {built.length === 0 && uploaded.length === 0 ? <p className="px-5 py-5 text-sm text-muted-foreground">{t("card.empty")}</p> : null}

      {built.length > 0 ? (
        <ul className="divide-y divide-border/60">
          {built.map((quote) => (
            <li key={quote.id}>
              <QuoteItem
                dealId={dealId}
                quote={quote}
                open={quote.id === newest?.id}
                products={productsByList[quote.priceListId ?? ""] ?? []}
                bundles={bundles}
                statuses={statuses}
                taxLabel={taxLabel}
                locale={locale}
              />
            </li>
          ))}
        </ul>
      ) : null}

      {uploaded.length > 0 ? (
        <div className="border-t border-border/60 px-5 py-4">
          <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{tq("documents")}</h3>
          {/* The delete rule differs here and the difference matters, so it is
              said where the × is rather than only in the service. A built quote
              can only go while it is a draft; an uploaded document has no status
              machine and no other way off the deal, so it goes regardless. Once its
              status says it went out it counts in Proposals Sent, as the note says. */}
          <p className="mt-1 text-xs text-muted-foreground">{t("card.uploadedRemovable")}</p>
          <ul className="mt-2 divide-y divide-border/60">
            {uploaded.map((doc) => (
              <li key={doc.id} className="flex items-center justify-between gap-3 py-2.5">
                <div className="flex min-w-0 items-start gap-2.5">
                  <Paperclip className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-foreground">{doc.name}</div>
                    <div className="text-xs text-muted-foreground">
                      {doc.quoteDate ? formatDate(doc.quoteDate, locale) : "—"}
                      {doc.status ? ` · ${doc.status}` : ""}
                      {doc.totalCentimes !== "0" ? ` · ${formatCentimes(doc.totalCentimes, doc.currency)}` : ""}
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  {doc.hasFile ? (
                    <a href={`/api/proposals/${doc.id}/file`} className="text-xs font-medium text-accent-700 hover:underline">
                      {t("card.download")}
                    </a>
                  ) : null}
                  {/* An uploaded document has no status machine and no edit form
                      — removing it is the only correction there is, so it is
                      offered whatever its status says. */}
                  <RemoveProposalMenu
                    dealId={dealId}
                    proposalId={doc.id}
                    name={doc.name}
                    label={t("card.actions.removeDocument", { name: doc.name })}
                    confirm={t("card.deleteQuoteConfirm")}
                  />
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </RecordCard>
  );
}

/** Start a quote: the price list fixes its currency for good. */
function NewQuoteForm({
  dealId,
  dealCurrency,
  priceLists,
}: {
  dealId: string;
  dealCurrency: string;
  priceLists: QuotePriceListOption[];
}) {
  const t = useTranslations("proposals");
  const formRef = useRef<HTMLFormElement>(null);
  const [state, action, pending] = useActionState(
    (prev: { error?: string }, formData: FormData) => createQuoteAction(dealId, prev, formData),
    {},
  );
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(formRef, pending, state.error, toastWords("quoteCreated"));
  return (
    <form ref={formRef} action={action} className="space-y-3">
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-muted-foreground">{t("card.form.priceList")}</span>
        <Select
          name="priceListId"
          // A list fixes the quote's currency for good, so the preselection is
          // one billed in the deal's own currency (the default list if it is),
          // else none. The workspace default alone put a GBP list on a EUR
          // deal; the automated quote shell already refuses to do that.
          defaultValue={
            (priceLists.find((l) => l.isDefault && l.currency === dealCurrency) ?? priceLists.find((l) => l.currency === dealCurrency))
              ?.id ?? ""
          }
        >
          <option value="">{t("card.form.noPriceList")}</option>
          {priceLists.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name} ({l.currency})
            </option>
          ))}
        </Select>
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-muted-foreground">{t("card.form.name")}</span>
          <input name="name" maxLength={300} placeholder={t("card.form.namePlaceholder")} className="fx-input" data-autofocus />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-muted-foreground">{t("card.form.date")}</span>
          <DateField name="quoteDate" />
        </label>
      </div>
      <ModalFooter label={t("card.form.start")} error={state.error} />
    </form>
  );
}

function QuoteItem({
  dealId,
  quote,
  open,
  products,
  bundles,
  statuses,
  taxLabel,
  locale,
}: {
  dealId: string;
  quote: QuoteRow;
  open: boolean;
  taxLabel: string;
  products: QuoteProductOption[];
  bundles: QuoteBundleOption[];
  statuses: string[];
  locale: string;
}) {
  const t = useTranslations("proposals");
  const tq = useTranslations("deals.page.quotes");
  const qf = (field: "name" | "status" | "discountPct" | "taxPct" | "quoteDate") =>
    patchQuoteFieldAction.bind(null, dealId, quote.id, field);
  const statusLabel = quote.status ? (t.has(`status.${quote.status}`) ? t(`status.${quote.status}`) : quote.status) : null;

  return (
    <details className="group" open={open}>
      <summary className="flex cursor-pointer list-none items-center gap-3 px-5 py-3.5 hover:bg-secondary/30 [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" aria-hidden />
        <span className="shrink-0 rounded-md bg-secondary px-1.5 py-0.5 text-[11px] font-bold text-muted-foreground tabular-nums">
          #{quote.quotePrefix}{quote.quoteNo}
        </span>
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{quote.name}</span>
        {statusLabel ? <Badge tone={STATUS_TONE[quote.status ?? ""] ?? "neutral"}>{statusLabel}</Badge> : null}
        {quote.quoteDate ? (
          <span className="hidden shrink-0 text-xs text-muted-foreground tabular-nums sm:inline">{formatDate(quote.quoteDate, locale)}</span>
        ) : null}
        <span className="shrink-0 text-sm font-semibold tabular-nums">{formatCentimes(quote.grandTotalCentimes, quote.currency)}</span>
      </summary>

      <div className="space-y-3 px-5 pb-5">
        {/* The quote's own facts, each edited in place. */}
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-lg bg-secondary/30 px-3 py-2 text-xs">
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <span className="text-muted-foreground">{t("card.form.name")}</span>
            <InlineEdit value={quote.name} action={qf("name")} label={t("card.form.quoteName")} />
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="text-muted-foreground">{t("card.form.status")}</span>
            <InlineEdit
              value={quote.status}
              action={qf("status")}
              label={t("card.form.status")}
              options={statuses.map((s) => ({ value: s, label: t.has(`status.${s}`) ? t(`status.${s}`) : s }))}
              placeholder={t("card.form.statusPlaceholder")}
            />
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="text-muted-foreground">{t("card.form.date")}</span>
            <InlineEdit value={quote.quoteDate} action={qf("quoteDate")} label={t("card.form.quoteDate")} inputType="date" />
          </span>
          {quote.priceListName ? (
            <span className="inline-flex items-center gap-1.5">
              <span className="text-muted-foreground">{t("card.form.priceList")}</span>
              <span className="font-medium">{quote.priceListName}</span>
            </span>
          ) : null}
          <span className="ml-auto inline-flex items-center gap-2">
            <a href={`/quotes/${quote.id}`} className="inline-flex items-center gap-1 font-medium text-accent-700 hover:underline">
              {t("card.openDocument")}
              <ExternalLink className="size-3" aria-hidden />
            </a>
            {/* Drafts only, and the service refuses the rest anyway. A quote that
                has been sent keeps its number and its place in the history — the
                way to take it off the table is the `rejected` status. */}
            {quote.status === "draft" ? (
              <RemoveProposalMenu
                dealId={dealId}
                proposalId={quote.id}
                name={t("card.actions.quoteNamed", { no: quote.quoteNo ?? "" })}
                label={t("card.actions.removeQuote", { no: quote.quoteNo ?? "" })}
                confirm={t("card.deleteQuoteConfirm")}
              />
            ) : null}
          </span>
        </div>

        {quote.lines.length > 0 ? (
          // The suite's data table, bare: numbers right-aligned in tabular
          // figures; the text column takes the width and the rest fit.
          <div className="overflow-x-auto">
            <table className="fx-table text-xs [--fx-cell-px:var(--fx-space-2)] max-sm:min-w-[540px]">
              <thead>
                <tr>
                  <th scope="col">{t("card.columns.description")}</th>
                  <th scope="col" className="fx-num w-px">{t("card.columns.qty")}</th>
                  <th scope="col" className="fx-num w-px">{t("card.columns.unit")}</th>
                  <th scope="col" className="fx-num w-px">{t("card.columns.disc")}</th>
                  <th scope="col" className="fx-num w-px">{t("card.columns.tax")}</th>
                  <th scope="col" className="fx-num w-px">{t("card.columns.total")}</th>
                  <th scope="col" className="w-px"><span className="sr-only">{t("card.columns.actions")}</span></th>
                </tr>
              </thead>
              <tbody>
                {quote.lines.map((line) => {
                  const lf = (field: "description" | "quantity" | "unitPrice" | "discountPct" | "taxPct") =>
                    patchQuoteLineFieldAction.bind(null, dealId, line.id, field);
                  return (
                    <tr key={line.id} className="group">
                      <td className="[overflow-wrap:anywhere]">
                        <InlineEdit value={line.description} action={lf("description")} label={t("card.columns.description")} />
                        {line.unit ? <span className="block text-muted-foreground">/ {line.unit}</span> : null}
                      </td>
                      <td className="fx-num">
                        <InlineEdit value={line.quantity} action={lf("quantity")} label={t("card.form.quantity")} />
                      </td>
                      <td className="fx-num">
                        {/* Editable, not just displayed: a bundle member the price
                            list had no price for lands here at zero on purpose, and
                            the rep has to be able to put the number in. */}
                        <InlineEdit value={centimesToAmount(line.unitPriceCentimes)} action={lf("unitPrice")} label={t("card.form.unitPrice")} />
                      </td>
                      <td className="fx-num">
                        <InlineEdit value={line.discountPct} action={lf("discountPct")} label={t("card.form.lineDiscountLabel")} />
                      </td>
                      <td className="fx-num">
                        {/* The line's own rate, else the quote's, shown greyed (DEAL-13); emptied, it follows the quote's again. */}
                        <InlineEdit
                          value={line.taxPct ?? quote.taxPct}
                          action={lf("taxPct")}
                          label={t("card.form.lineTaxLabel")}
                          className={line.taxPct === null ? "text-muted-foreground" : undefined}
                        />
                      </td>
                      <td className="fx-num font-medium">{formatCentimes(line.lineTotalCentimes, quote.currency)}</td>
                      <td className="fx-num">
                        {/* A removed line cannot be got back, and the quote total
                            moves under the rep's feet, so the menu asks first. */}
                        <RowActions
                          size="xs"
                          label={t("card.actions.actionsFor", { name: line.description })}
                          actions={[
                            {
                              label: t("card.actions.removeLine"),
                              tone: "danger",
                              run: removeQuoteLineAction.bind(null, dealId, line.id),
                              done: tq("lineRemoved"),
                              confirm: { ...confirmOptions(t("card.deleteLineConfirm")), confirmLabel: t("card.actions.removeLine") },
                            },
                          ]}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">{tq("noLines")}</p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/50 pt-3">
          <div className="flex flex-wrap gap-2">
            <Popup
              label={t("card.form.addLine")}
              icon={<Plus className="size-3.5" aria-hidden />}
              title={tq("addLineTitle", { no: quote.quoteNo ?? "" })}
              description={tq("addLineHint")}
            >
              <AddLineForm dealId={dealId} quoteId={quote.id} products={products} quoteTaxPct={quote.taxPct} />
            </Popup>
            {bundles.length > 0 && quote.priceListId ? (
              <Popup
                label={t("card.form.addBundle")}
                title={tq("addBundleTitle", { no: quote.quoteNo ?? "" })}
                description={tq("addBundleHint")}
              >
                <AddBundleForm dealId={dealId} quoteId={quote.id} bundles={bundles} />
              </Popup>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs">
            <span className={cx("inline-flex items-center gap-1.5", quote.lines.length === 0 && "opacity-60")}>
              <span className="text-muted-foreground">{t("card.form.overallDiscount")}</span>
              <InlineEdit value={quote.discountPct} action={qf("discountPct")} label={t("card.form.overallDiscountLabel")} />
              <span className="text-muted-foreground">%</span>
            </span>
            <span className={cx("inline-flex items-center gap-1.5", quote.lines.length === 0 && "opacity-60")}>
              <span className="text-muted-foreground">{taxLabel}</span>
              <InlineEdit value={quote.taxPct} action={qf("taxPct")} label={`${taxLabel} %`} />
              <span className="text-muted-foreground">%</span>
            </span>
          </div>
        </div>

        {/* The number the rep reads out is tax-inclusive, so the steps to it are
            spelled out rather than left to be worked out. */}
        <dl className="ml-auto w-full max-w-xs space-y-1 text-xs">
          {quote.discountCentimes !== "0" ? (
            <div className="flex justify-between gap-4 text-muted-foreground">
              <dt>{t("card.form.overallDiscount")}</dt>
              <dd className="tabular-nums">{t("card.lessDiscount", { value: formatCentimes(quote.subtotalCentimes, quote.currency), pct: quote.discountPct })}</dd>
            </div>
          ) : null}
          {quote.taxes.length === 1 ? (
            <div className="flex justify-between gap-4 text-muted-foreground">
              <dt>{taxLabel}</dt>
              <dd className="tabular-nums">
                {formatCentimes(quote.totalCentimes, quote.currency)} + {quote.taxes[0]!.pct}%
              </dd>
            </div>
          ) : (
            // Lines at several rates (DEAL-13): what each rate adds.
            quote.taxes.map((tax) => (
              <div key={tax.pct} className="flex justify-between gap-4 text-muted-foreground">
                <dt>{taxLabel} {tax.pct}%</dt>
                <dd className="tabular-nums">+ {formatCentimes(tax.taxCentimes, quote.currency)}</dd>
              </div>
            ))
          )}
          <div className="flex justify-between gap-4 border-t border-border/60 pt-1 text-sm font-semibold">
            <dt>{t("card.columns.total")}</dt>
            <dd className="tabular-nums">{formatCentimes(quote.grandTotalCentimes, quote.currency)}</dd>
          </div>
        </dl>
      </div>
    </details>
  );
}

/** A line from the catalogue, or typed. */
function AddLineForm({ dealId, quoteId, products, quoteTaxPct }: { dealId: string; quoteId: string; products: QuoteProductOption[]; quoteTaxPct: string }) {
  const t = useTranslations("proposals");
  const formRef = useRef<HTMLFormElement>(null);
  const [state, action, pending] = useActionState(addQuoteLineAction.bind(null, dealId, quoteId), {});
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(formRef, pending, state.error, toastWords("lineAdded"));
  return (
    <form ref={formRef} action={action} className="space-y-3">
      {products.length > 0 ? (
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-muted-foreground">{t("card.form.product")}</span>
          <Select name="productId">
            <option value="">{t("card.form.typeLine")}</option>
            {products.map((p) => (
              <option key={p.productId} value={p.productId}>
                {p.name}
                {p.sku ? ` (${p.sku})` : ""}
              </option>
            ))}
          </Select>
        </label>
      ) : null}
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-muted-foreground">{t("card.form.lineDescription")}</span>
        <input name="description" maxLength={500} placeholder={t("card.form.descriptionPlaceholder")} className="fx-input" data-autofocus />
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-muted-foreground">{t("card.form.quantity")}</span>
          <input name="quantity" type="number" step="0.001" min="0.001" defaultValue="1" className="fx-input" />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-muted-foreground">{t("card.form.unitPrice")}</span>
          <input name="unitPrice" type="number" step="0.01" min="0" placeholder={t("card.form.pricePlaceholder")} className="fx-input" />
        </label>
      </div>
      {/* Its own rate, or blank for the quote's (DEAL-13). */}
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-muted-foreground">{t("card.form.lineTaxLabel")}</span>
        <input name="taxPct" type="number" step="0.01" min="0" max="100" placeholder={t("card.form.lineTaxPlaceholder", { pct: quoteTaxPct })} className="fx-input" />
      </label>
      <ModalFooter label={t("card.form.addLine")} error={state.error} />
    </form>
  );
}

/** A bundle, priced against the quote's list. A member without a price stays open here to say so. */
function AddBundleForm({ dealId, quoteId, bundles }: { dealId: string; quoteId: string; bundles: QuoteBundleOption[] }) {
  const t = useTranslations("proposals");
  const formRef = useRef<HTMLFormElement>(null);
  const [state, action, pending] = useActionState(addBundleToQuoteAction.bind(null, dealId, quoteId), {});
  // A notice is a bundle that went on with a gap in it: the dialog stays to say so.
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(formRef, pending, state.error ?? state.notice, toastWords("bundleAdded"));
  return (
    <form ref={formRef} action={action} className="space-y-3">
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-muted-foreground">{t("card.form.bundle")}</span>
        <Select name="bundleId">
          {bundles.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </Select>
      </label>
      {/* `status`, not `alert`: the bundle went on. Announcing a successful add
          as a failure is how a rep re-submits and ends up with it twice. */}
      {state.notice ? (
        <p className="text-xs text-muted-foreground" role="status">
          {state.notice}
        </p>
      ) : null}
      <ModalFooter label={t("card.form.addBundle")} error={state.error} />
    </form>
  );
}

/**
 * The ⋯ menu that takes a whole quote, or an uploaded document, off the deal.
 *
 * Same confirm-then-run shape as the per-line menu: the row cannot be got back
 * and the deal's value moves, so it asks first. A refusal (a quote that left
 * draft in another tab) comes back as the menu's error toast.
 */
function RemoveProposalMenu({
  dealId,
  proposalId,
  name,
  label,
  confirm,
}: {
  dealId: string;
  proposalId: string;
  name: string;
  label: string;
  confirm: string;
}) {
  const t = useTranslations("proposals");
  return (
    <RowActions
      size="xs"
      label={t("card.actions.actionsFor", { name })}
      actions={[
        {
          label,
          tone: "danger",
          run: removeProposalAction.bind(null, dealId, proposalId),
          confirm: { ...confirmOptions(confirm), confirmLabel: t("card.actions.remove") },
        },
      ]}
    />
  );
}
