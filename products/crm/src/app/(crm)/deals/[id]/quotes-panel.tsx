"use client";

import { type ComponentProps, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronRight, ExternalLink, Paperclip, Plus, Send } from "lucide-react";
import { formatCentimes } from "@/common/money";
import { InlineEdit } from "@/components/inline-edit";
import { Badge, type BadgeTone, cx, formatDate } from "@/components/ui";
import type { QuoteValueQuestion } from "@/modules/proposals/deal-value";
import type { QuoteRecipient } from "@/modules/proposals/quote-mail";
import type { QuoteRow } from "@/modules/proposals/quotes";
import {
  addBundleToQuoteAction,
  addQuoteLineAction,
  createQuoteAction,
  patchQuoteFieldAction,
  patchQuoteLineFieldAction,
  removeProposalAction,
  removeQuoteLineAction,
  sendQuoteAction,
  takeQuoteValueAction,
} from "../quote-actions";
import { AppAction } from "@brand/react/OtherApp";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { buttonClass, Select } from "@brand/react/controls";
import { confirmOptions } from "@brand/react/overlay";
import { RowActions } from "@brand/react/RowActions";
import { Popup } from "@/components/popup";
import { Choices, DateField } from "@/components/fields";
import { ModalFooter } from "@/components/modal";
import { RecordCard } from "@/components/record/parts";
import type { PaperStatus } from "@/db/schema/paper";
import { SigningLink } from "./paper-panel";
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

function centimesToAmount(centimes: string): string {
  const negative = centimes.startsWith("-");
  const digits = (negative ? centimes.slice(1) : centimes).padStart(3, "0");
  return `${negative ? "-" : ""}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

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
  send,
  signing,
  otherValue,
}: {
  dealId: string;
  /** The deal's own currency: a new quote starts on a price list billed in it. */
  dealCurrency: string;
  quotes: QuoteRow[];
  taxLabel: string;
  priceLists: QuotePriceListOption[];
  productsByList: Record<string, QuoteProductOption[]>;
  bundles: QuoteBundleOption[];
  statuses: string[];
  locale: string;
  /** The business day today. */
  today: string;
  send: SendQuote;
  /** The quotes sent to be signed, by the quote's id. */
  signing: Record<string, QuoteSigning>;
  otherValue: QuoteValueQuestion | null;
}) {
  const t = useTranslations("proposals");
  const tq = useTranslations("deals.page.quotes");
  const built = quotes.filter((q) => q.quoteNo !== null);
  const uploaded = quotes.filter((q) => q.quoteNo === null);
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
                send={send}
                signing={signing[quote.id] ?? null}
                otherValue={otherValue?.quoteId === quote.id ? otherValue : null}
              />
            </li>
          ))}
        </ul>
      ) : null}

      {uploaded.length > 0 ? (
        <div className="border-t border-border/60 px-5 py-4">
          <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{tq("documents")}</h3>
          {/*
           * A built quote can only go while it is a draft; an uploaded document goes regardless, though once sent it
           * counts in Proposals Sent.
           */}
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
                  {/*
                   * An uploaded document has no status machine and no edit form: removing it is the only correction,
                   * whatever its status.
                   */}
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

interface SendQuote {
  to: QuoteRecipient[];
  /** Why no mail can go out from here, or null. */
  off: string | null;
  pdf: boolean;
  sign: boolean;
  replyTo: string;
  sender: string;
  seller: string;
}

export interface QuoteSigning {
  /** Its kind among the deal's papers, which its signing link is asked by. */
  kind: string;
  status: PaperStatus;
  name: string | null;
  sentAt: string | null;
  completedAt: string | null;
  url: string | null;
  labels: ComponentProps<typeof SigningLink>["labels"];
}

function Signing({ dealId, signing, locale }: { dealId: string; signing: QuoteSigning; locale: string }) {
  const tq = useTranslations("deals.page.quotes");
  const name = signing.name ?? "";
  const said =
    signing.status === "sent"
      ? tq("outToSign", { name, date: formatDate(signing.sentAt, locale) })
      : signing.status === "completed"
        ? tq("signedOn", { name, date: formatDate(signing.completedAt, locale) })
        : signing.status === "declined"
          ? tq("signDeclined", { name })
          : signing.status === "expired"
            ? tq("signExpired")
            : signing.status === "voided"
              ? tq("signVoided")
              : null;
  if (!said) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs" data-quote-signing={signing.status}>
      <span className="font-medium">{said}</span>
      {signing.url ? (
        <AppAction app="corsac" size="sm" href={signing.url}>
          {tq("openInSignatures")}
        </AppAction>
      ) : null}
      {signing.status === "sent" ? <SigningLink dealId={dealId} kind={signing.kind} labels={signing.labels} /> : null}
    </div>
  );
}

function SendQuoteForm({ dealId, quoteId, send }: { dealId: string; quoteId: string; send: SendQuote }) {
  const tq = useTranslations("deals.page.quotes");
  const td = useTranslations("quoteDocument");
  const formRef = useRef<HTMLFormElement>(null);
  // Signing is offered first: an answer given there comes back by itself.
  const [how, setHow] = useState<"sign" | "read">(send.sign ? "sign" : "read");
  const words = (p?: QuoteRecipient, as = how) => td(as === "sign" ? "sign.message" : "mail.message", { name: p?.firstName ?? "", sender: send.sender, seller: send.seller });
  const first = send.to.find((p) => !p.unsubscribed) ?? send.to[0];
  const [message, setMessage] = useState(() => words(first));
  const [state, action, pending] = useActionState<{ error?: string; notice?: string }, FormData>(sendQuoteAction.bind(null, dealId, quoteId), {});
  useCloseDialogOnSuccess(formRef, pending, state.error, state.notice);
  const why = (send.sign ? null : send.off) ?? (!first ? td("mail.nobody") : first.unsubscribed ? td("mail.unsubscribed", { name: first.name }) : null);
  if (why) return <p className="text-sm text-muted-foreground">{why}</p>;
  return (
    <form ref={formRef} action={action} className="space-y-3">
      {send.sign && !send.off ? (
        <Choices
          name="how"
          label={tq("sendHow")}
          value={how}
          onChange={(next) => {
            const now = send.to.find((p) => words(p) === message);
            if (now) setMessage(words(now, next));
            setHow(next);
          }}
          options={[{ value: "sign", label: tq("sendHowSign") }, { value: "read", label: tq("sendHowRead") }]}
        />
      ) : (
        <input type="hidden" name="how" value={how} />
      )}
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-muted-foreground">{tq("sendTo")}</span>
        <Select
          name="contactId"
          defaultValue={first?.contactId}
          onChange={(e) => {
            const next = send.to.find((p) => p.contactId === e.target.value);
            if (next && send.to.some((p) => words(p) === message)) setMessage(words(next));
          }}
        >
          {send.to.map((p) => (
            <option key={p.contactId} value={p.contactId} disabled={p.unsubscribed}>
              {p.unsubscribed ? tq("sendToUnsubscribed", { name: p.name }) : `${p.name} (${p.email})`}
            </option>
          ))}
        </Select>
      </label>
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-muted-foreground">{tq("sendMessage")}</span>
        <textarea name="message" className="fx-textarea w-full" rows={7} maxLength={5000} required value={message} onChange={(e) => setMessage(e.target.value)} />
      </label>
      <p className="text-xs text-muted-foreground">{how === "sign" ? tq("sendHoldsSign") : tq(send.pdf ? "sendHoldsPdf" : "sendHolds", { email: send.replyTo })}</p>
      <ModalFooter label={tq("send")} error={state.error} />
    </form>
  );
}

function OtherValue({ dealId, question }: { dealId: string; question: QuoteValueQuestion }) {
  const tq = useTranslations("deals.page.quotes");
  const [state, action, pending] = useActionState(() => takeQuoteValueAction(dealId), {} as { error?: string });
  const total = formatCentimes(question.totalCentimes, question.currency);
  return (
    <form action={action} className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-secondary/30 px-3 py-2 text-xs">
      <span>
        {question.valueCentimes
          ? tq("otherValue", { total, value: formatCentimes(question.valueCentimes, question.valueCurrency) })
          : tq("otherValueUnset", { total })}
        {state.error ? <span className="block text-danger-700" role="alert">{state.error}</span> : null}
      </span>
      <button type="submit" disabled={pending} className={buttonClass({ size: "sm" })}>
        {tq("useTotal", { total })}
      </button>
    </form>
  );
}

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
          // Preselect a list billed in the deal's own currency (the default list if it is), else none.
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
  send,
  signing,
  otherValue,
}: {
  dealId: string;
  send: SendQuote;
  signing: QuoteSigning | null;
  otherValue: QuoteValueQuestion | null;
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
        {otherValue ? <OtherValue dealId={dealId} question={otherValue} /> : null}
        {signing ? <Signing dealId={dealId} signing={signing} locale={locale} /> : null}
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
            {/*
             * Drafts only, and the service refuses the rest. A sent quote keeps its number: the way to take it off the
             * table is the `rejected` status.
             */}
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
                        {/*
                         * Editable: a bundle member the price list had no price for lands here at zero on purpose, for the rep to
                         * fill in.
                         */}
                        <InlineEdit value={centimesToAmount(line.unitPriceCentimes)} action={lf("unitPrice")} label={t("card.form.unitPrice")} />
                      </td>
                      <td className="fx-num">
                        <InlineEdit value={line.discountPct} action={lf("discountPct")} label={t("card.form.lineDiscountLabel")} />
                      </td>
                      <td className="fx-num">
                        {/* The line's own rate, else the quote's, shown greyed; emptied, it follows the quote's again. */}
                        <InlineEdit
                          value={line.taxPct ?? quote.taxPct}
                          action={lf("taxPct")}
                          label={t("card.form.lineTaxLabel")}
                          className={line.taxPct === null ? "text-muted-foreground" : undefined}
                        />
                      </td>
                      <td className="fx-num font-medium">{formatCentimes(line.lineTotalCentimes, quote.currency)}</td>
                      <td className="fx-num">
                        {/* A removed line cannot be got back, so the menu asks first. */}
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
            {quote.lines.length > 0 && quote.status !== "accepted" && quote.status !== "rejected" && signing?.status !== "sent" ? (
              <Popup
                label={tq(quote.status === "sent" ? "sendAgain" : "sendToCustomer")}
                icon={<Send className="size-3.5" aria-hidden />}
                title={tq("sendTitle", { no: `${quote.quotePrefix}${quote.quoteNo}` })}
                dialogSize="lg"
              >
                <SendQuoteForm dealId={dealId} quoteId={quote.id} send={send} />
              </Popup>
            ) : null}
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

        {/* The total is tax-inclusive, so the steps to it are spelled out. */}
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
      {/* Its own rate, or blank for the quote's. */}
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-muted-foreground">{t("card.form.lineTaxLabel")}</span>
        <input name="taxPct" type="number" step="0.01" min="0" max="100" placeholder={t("card.form.lineTaxPlaceholder", { pct: quoteTaxPct })} className="fx-input" />
      </label>
      <ModalFooter label={t("card.form.addLine")} error={state.error} />
    </form>
  );
}

/** A member without a price stays open here to say so. */
function AddBundleForm({ dealId, quoteId, bundles }: { dealId: string; quoteId: string; bundles: QuoteBundleOption[] }) {
  const t = useTranslations("proposals");
  const formRef = useRef<HTMLFormElement>(null);
  const [state, action, pending] = useActionState(addBundleToQuoteAction.bind(null, dealId, quoteId), {});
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
      {/* `status`, not `alert`: the bundle went on, and announcing a failure is how a rep adds it twice. */}
      {state.notice ? (
        <p className="text-xs text-muted-foreground" role="status">
          {state.notice}
        </p>
      ) : null}
      <ModalFooter label={t("card.form.addBundle")} error={state.error} />
    </form>
  );
}

/** The row cannot be got back and the deal's value moves, so it asks first. */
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
