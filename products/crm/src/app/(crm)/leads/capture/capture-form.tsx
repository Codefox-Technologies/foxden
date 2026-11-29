"use client";

import Link from "next/link";
import { type ReactNode } from "react";
import { useActionState } from "@/components/toasts";
import { useTranslations } from "next-intl";
import { ArrowUpRight, Check, Loader2 } from "lucide-react";
import { Avatar } from "@brand/react/Avatar";
import { Button } from "@/components/ui";
import { type CapturePayload, type CaptureState, captureLinkedinAction } from "./actions";

/** A side card: its head, then its body. */
function SideCard({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <section className="fx-card overflow-hidden">
      <div className="flex items-center gap-3 border-b border-border px-5 py-3.5">{title}</div>
      <div className="space-y-3 px-5 py-4">{children}</div>
    </section>
  );
}

/** Confirm card for a captured LinkedIn profile — shows the scraped fields the
 * extension sent, the credit balance, and a single "Capture to CRM" button
 * (create the pre-filled lead + enrich). A deliberate click, since it spends Lusha
 * credits where Lusha is configured. Dedup happens on the page (already-known
 * people never reach here).
 *
 * Laid out like a record page (FNC-245): the profile in the wide column, with
 * the person's initials, name and line; what saving does and the button in the
 * narrow one, which turns into the outcome once it is pressed. */
export function CaptureForm({
  payload,
  lushaEnabled,
  creditsRemaining,
  existing,
}: {
  payload: CapturePayload;
  /** Without a key the lead is created from the scraped fields alone, so the
   * copy promises no enrichment and no credits. */
  lushaEnabled: boolean;
  creditsRemaining: number | null;
  existing?: { id: string; name: string } | null;
}) {
  const action = captureLinkedinAction.bind(null, payload);
  const [state, formAction, pending] = useActionState<CaptureState, FormData>(action, {});
  // The catalogue's words, so an instance that calls a lead something else
  // reads its own word here too (`lead_noun`).
  const t = useTranslations("leads.capture");
  const titleLine = [payload.jobTitle, payload.company].filter(Boolean).join(" · ");
  const fullName = payload.name || [payload.firstName, payload.lastName].filter(Boolean).join(" ");
  const done = state.status === "ok" || state.status === "exists";

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
      <div className="min-w-0 space-y-4">
        {existing && !done ? (
          <div className="rounded-xl border border-border border-l-2 border-l-[var(--fx-accent)] bg-[var(--fx-surface)] px-4 py-3 text-sm">
            <p className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-medium text-foreground">Already in your CRM</span>
              <Link href={`/contacts/${existing.id}`} className="inline-flex items-center gap-0.5 font-medium text-accent-700 hover:text-accent-800">
                open {existing.name || "the contact"}
                <ArrowUpRight size={14} aria-hidden />
              </Link>
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Sending won't make a duplicate or spend credits: it only fills any blank fields from
              this profile.
            </p>
          </div>
        ) : null}

        <section className="fx-card overflow-hidden" aria-labelledby="capture-profile">
          <div className="flex items-center gap-4 border-b border-border px-5 py-4">
            <Avatar name={fullName || "LinkedIn"} size="xl" />
            <div className="min-w-0">
              <h2 id="capture-profile" className="text-lg font-semibold break-words">
                {fullName || <span className="text-muted-foreground">No name sent</span>}
              </h2>
              {titleLine ? <p className="text-sm break-words text-muted-foreground">{titleLine}</p> : null}
              {payload.location ? <p className="text-xs break-words text-muted-foreground">{payload.location}</p> : null}
            </div>
          </div>
          <dl className="px-5 py-1.5">
            <div className="flex flex-col gap-1 py-2.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
              <dt className="shrink-0 text-xs text-muted-foreground">LinkedIn</dt>
              <dd className="min-w-0 text-sm font-medium sm:text-right">
                <a
                  href={payload.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-0.5 break-all text-accent-700 hover:text-accent-800"
                >
                  {payload.url.replace(/^https?:\/\/(www\.)?/, "")}
                  <ArrowUpRight size={14} className="shrink-0" aria-hidden />
                </a>
              </dd>
            </div>
          </dl>
          {payload.about ? (
            <div className="border-t border-border px-5 py-3.5">
              <p className="text-xs text-muted-foreground">About</p>
              <p className="mt-1 text-sm text-muted-foreground">{payload.about.slice(0, 400)}</p>
            </div>
          ) : null}
        </section>
      </div>

      <aside className="min-w-0">
        {done ? (
          <SideCard
            title={
              <>
                <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-success-100 text-success-700">
                  <Check size={16} aria-hidden />
                </span>
                <h2 className="text-base font-semibold">{state.status === "ok" ? "Captured" : "Already in your CRM"}</h2>
              </>
            }
          >
            <p className="text-sm" role="status">
              {state.message}
            </p>
            {state.leadId ? (
              <Link href={`/leads/${state.leadId}`} className="inline-flex items-center gap-1 text-sm font-medium text-accent-700 hover:text-accent-800">
                {t("openLead")}
                <ArrowUpRight size={14} aria-hidden />
              </Link>
            ) : state.contactId ? (
              <Link href={`/contacts/${state.contactId}`} className="inline-flex items-center gap-1 text-sm font-medium text-accent-700 hover:text-accent-800">
                Open the contact
                <ArrowUpRight size={14} aria-hidden />
              </Link>
            ) : null}
          </SideCard>
        ) : (
          <SideCard title={<h2 className="text-base font-semibold">Save to your CRM</h2>}>
            <p className="text-sm text-muted-foreground">
              {existing ? t("hintExisting") : lushaEnabled ? t("hintNewEnriched") : t("hintNew")}
            </p>
            {!existing && creditsRemaining != null ? (
              <p className="text-xs text-muted-foreground">{creditsRemaining.toLocaleString()} Lusha credits left.</p>
            ) : null}
            <form action={formAction}>
              <Button variant="primary" type="submit" disabled={pending} className="w-full">
                {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {pending ? "Working…" : existing ? "Fill missing fields from LinkedIn" : "Capture to CRM"}
              </Button>
              {state.status === "error" ? (
                <p className="mt-3 rounded-xl border border-border border-l-2 border-l-[var(--fx-danger)] bg-[var(--fx-surface)] px-4 py-3 text-sm" role="alert">
                  {state.message}
                </p>
              ) : null}
            </form>
          </SideCard>
        )}
      </aside>
    </div>
  );
}
