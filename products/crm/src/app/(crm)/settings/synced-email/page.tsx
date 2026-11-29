import Link from "next/link";
import { MailWarning } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { pageParam } from "@/lib/pager";
import { features } from "@/config/env";
import {
  autoKeepReason,
  checkGmailStatus,
  direction,
  isResidue,
  listSyncedEmails,
  SYNCED_EMAIL_LIMIT,
  type GmailStatus,
  type SyncedEmailRow,
} from "@/modules/integrations/google/residue";
import { Badge, LinkButton, NoValue, Pager, Table, Td, Th, formatDateTime } from "@/components/ui";
import { EmptyState } from "@brand/react/feedback";
import { SettingsPageHeader, SettingsSection } from "../components";
import { RetractForm } from "./retract-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "Synced email" };

/**
 * The Gmail sync ledger, and the button that clears a row off a timeline.
 *
 * Bastian has been looking at leftover drafts on his contacts since 26 August
 * and the only lever was `scripts/retract-synced-drafts.ts`, which needs a
 * shell on the production box. This is that script's report and its `--only`
 * flag, for someone who has a browser instead.
 *
 * Asking Gmail is behind `?check=1` rather than automatic. It is one API call
 * per row shown — cheap, but real, and paid on every page load if it were the
 * default. The list is worth reading without it: what a row was, when, which
 * way it went, and whose mailbox it came from.
 *
 * The ledger holds a row per synced message, not per leftover draft, so on a
 * mature mailbox it is thousands of rows and the check would be thousands of
 * API calls. Both are bounded by reading the newest `SYNCED_EMAIL_LIMIT` only.
 *
 * A 404 from Gmail — "gone" below — is the whole point and is deliberately not
 * decided for you. Gmail cannot say whether an id it no longer resolves was a
 * draft that was discarded, a draft that was re-saved (each save mints a new id
 * and orphans the last), or a real message someone deleted out of that mailbox.
 * The two rules that CAN be settled are settled: an inbound message is not a
 * draft of ours, and a hand-imported row was put there by a rep pressing a
 * button rather than by the sync. Everything else is a judgement, so it is
 * shown to a person and left ticked off.
 */

const STATUS_META: Record<GmailStatus, { label: string; tone: "serious" | "good" | "neutral" | "accent" }> = {
  draft: { label: "still a draft", tone: "serious" },
  missing: { label: "gone from the mailbox", tone: "accent" },
  real: { label: "real message", tone: "good" },
  error: { label: "could not ask", tone: "neutral" },
  unknown: { label: "no message id", tone: "neutral" },
};

export default async function SyncedEmailPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [, tp] = await Promise.all([requireAdmin(), getTranslations("settings.pages")]);
  const params = await searchParams;
  const checked = params.check === "1";

  if (!features.mailSync()) {
    return (
      <div>
        <SettingsPageHeader
          icon={MailWarning}
          title={tp("syncedEmailTitle")}
          description={tp("syncedEmailDescription")}
        />
        <EmptyState
          title="No mailbox provider is configured"
          hint={
            // Sign-in only is a choice rather than something missing, so the
            // usual instruction would send an admin to set what is already set.
            features.googleSignInOnly()
              ? "Google is sign-in only here (GOOGLE_SIGNIN_ONLY=true), so no mailbox is synced. Set it to false and restart, then connect a mailbox in Integrations, to use this."
              : "Set GOOGLE_PROVIDER, or MICROSOFT_PROVIDER with the Entra app registration, and connect a mailbox in Integrations before using this."
          }
        />
      </div>
    );
  }

  // Capped AND paged. The cap is what keeps `?check=1` to 200 Gmail calls; the
  // pager is what stops the cap hiding rows, which on the one screen whose
  // buttons retract things would mean older residue could never be reached.
  const page = pageParam(params.page);
  const { rows, total } = await listSyncedEmails(
    db,
    SYNCED_EMAIL_LIMIT,
    (page - 1) * SYNCED_EMAIL_LIMIT,
  );
  const status = checked ? await checkGmailStatus(db, rows) : new Map<string, GmailStatus>();

  // Ordering exists to put the decision first: the rows Gmail no longer
  // resolves, then the ones it still calls drafts, then everything else. Before
  // a check there is nothing to order by, so it stays newest-first.
  const rank = (row: SyncedEmailRow) => {
    const s = status.get(row.ledgerId);
    return s === "missing" ? 0 : s === "draft" ? 1 : s === "error" || s === "unknown" ? 2 : 3;
  };
  const ordered = checked ? [...rows].sort((a, b) => rank(a) - rank(b)) : rows;
  // The same predicate marks the row and sizes the select button, so the count
  // in the button is exactly the set the button will tick. Before a check there
  // is no verdict, so nothing is residue.
  const residue = (row: SyncedEmailRow) => isResidue(row, status.get(row.ledgerId));
  const actionable = ordered.filter(residue).length;

  return (
    <div>
      <SettingsPageHeader
        icon={MailWarning}
        title={tp("syncedEmailTitle")}
        description={tp("syncedEmailDescription")}
        actions={
          <LinkButton
            href={checked ? "/settings/synced-email" : "/settings/synced-email?check=1"}
            variant={checked ? "secondary" : "primary"}
            prefetch={false}
          >
            {checked ? "Clear check" : "Check against the mailboxes"}
          </LinkButton>
        }
      />

      <SettingsSection
        title={`${total} synced ${total === 1 ? "email" : "emails"}${
          total > SYNCED_EMAIL_LIMIT ? `; newest ${SYNCED_EMAIL_LIMIT} first` : ""
        }`}
        description={
          checked
            ? `Asked each row's mailbox (Gmail or Outlook) about the rows below. ${actionable} look${actionable === 1 ? "s" : ""} like residue: gone or still a draft, outbound, written by the sync. Nothing has been removed; select rows and press Retract to take them off a timeline, which also records the tombstone that stops the sync writing them back.`
            : "Rows the background sync wrote, from Gmail and Outlook. Press “Check against the mailboxes” to ask which of them each mailbox still knows about; a read, one API call per row shown, so it is not done automatically. Nothing comes off a timeline until you select rows and press Retract."
        }
        flush
      >
        {rows.length === 0 ? (
          <div className="p-5">
            <EmptyState fox="ear"
              title="Nothing synced yet"
              hint="Connect a mailbox in Integrations; the worker picks up contact correspondence on its next tick."
            />
          </div>
        ) : (
          <RetractForm residueCount={actionable}>
            {/* One copy of each row, never a second card layout: the form
                reads `input[name="ledgerId"]` across the whole DOM with no
                visibility filter, so a hidden duplicate of each row would count
                and post every selection twice. The table stacks a row into
                one record on a phone instead (fx-table-stack). */}
            <Table className="fx-table-stack table-fixed">
              <thead>
                <tr>
                  <Th className="w-12">
                    <span className="sr-only">Select</span>
                  </Th>
                  <Th>Subject</Th>
                  <Th className="w-[18%]">Contact</Th>
                  <Th className="w-[16%]">When</Th>
                  <Th className="fx-col-secondary w-[16%]">Mailbox</Th>
                  <Th className="fx-col-secondary w-[10%]">Provider</Th>
                  <Th className="w-[14%]">Mailbox says</Th>
                </tr>
              </thead>
              <tbody>
                {ordered.map((row) => {
                  const keep = autoKeepReason(row);
                  const s = status.get(row.ledgerId);
                  const dir = direction(row);
                  return (
                    <tr key={row.ledgerId}>
                      <Td className="fx-cell-end">
                        <input
                          type="checkbox"
                          name="ledgerId"
                          value={row.ledgerId}
                          data-residue={residue(row) ? "1" : undefined}
                          aria-label={`Retract “${row.title}”`}
                          className="size-4 rounded border-input accent-[var(--fx-accent-fill)]"
                        />
                      </Td>
                      <Td className="fx-cell-primary">
                        <span className="block font-medium text-foreground sm:truncate" title={row.title}>{row.title}</span>
                        <span className="fx-cell-sub">
                          {[
                            dir === "out" ? "outbound" : dir === "in" ? "inbound" : "direction unknown",
                            row.source,
                            keep ? `keep · ${keep}` : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      </Td>
                      <Td>
                        <Link
                          href={`/contacts/${row.contactId}`}
                          className="block font-medium text-foreground hover:text-accent-700 sm:truncate"
                        >
                          {row.contactName || "(no name)"}
                        </Link>
                      </Td>
                      <Td className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                        {formatDateTime(row.occurredAt)}
                      </Td>
                      <Td className="fx-col-secondary truncate text-xs text-muted-foreground">{row.mailbox ?? <NoValue />}</Td>
                      <Td className="fx-col-secondary text-xs text-muted-foreground">
                        {row.provider === "microsoft" ? "Outlook" : "Gmail"}
                      </Td>
                      <Td>
                        {s ? (
                          <Badge tone={STATUS_META[s].tone}>{STATUS_META[s].label}</Badge>
                        ) : (
                          <span className="text-xs text-muted-foreground/70">not checked</span>
                        )}
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          </RetractForm>
        )}

        {/* PagerLinks carries the live query string, so `?check=1` survives a
            page turn on its own — the check is per page, and dropping it on
            every Older would make the button useless past row 200. */}
        <div className="border-t border-border/60 px-5 py-3 empty:hidden">
          <Pager
            path="/settings/synced-email"
            param="page"
            page={page}
            pageSize={SYNCED_EMAIL_LIMIT}
            total={total}
            shown={rows.length}
          />
        </div>
      </SettingsSection>
    </div>
  );
}
