import NextLink from "next/link";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { IdentCell, Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { NetworkMark } from "@/components/moments/NetworkMarks";
import { StateMark } from "@/components/moments/StateMark";
import type { DestinationView, RunView } from "@/lib/paid/audiences";
import { LIMITS } from "@/lib/paid/platforms/limits";
import { removeAudienceAction } from "@/app/(app)/ads/[id]/actions";
import { DecideDialog, DestinationActions } from "./AudienceActions";
import { AD_CHANNEL } from "./marks";
import { DESTINATION_WORDS, destinationMark } from "./states";

const n = (v: number) => v.toLocaleString("en-GB");
const ran = (r: { added: number; removed: number }) => `${n(r.added)} added, ${n(r.removed)} removed`;

/** Failures whose fix is the account's (accept the terms, reconnect it, select it at Zernio, then Check): a link there. */
const FIXED_ON_ACCOUNTS = new Set(["terms", "auth_revoked", "forbidden", "not_eligible"]);

const WHY_WORDS: Readonly<Record<string, string>> = { release: "Released", daily: "Daily", asked: "Sync now", removal: "Removals", remake: "Made anew" };
const OUTCOME_WORDS: Readonly<Record<string, string>> = { done: "Done", partial: "Some addresses refused", failed: "Needs a look", guarded: "Paused: ten times the people" };

/**
 * A live audience's destinations (DESIGN 3.2): one line per ad account, its state in words, the platform's size in its
 * own words, what the last sync did, and Remove (one destination, or all at its foot) for a person who can manage the
 * app. A failure reads as its fix; a disconnected account says the lists cannot be changed from here.
 */
export function DestinationsCard({ audienceId, name, destinations, manage }: { audienceId: string; name: string; destinations: DestinationView[]; manage: boolean }) {
  const shown = destinations.filter((d) => d.released || d.state !== "pending");
  const removable = manage && shown.some((d) => d.released && d.state !== "removed");
  return (
    <section className="growth-stack" aria-labelledby="audience-destinations">
      <SectionHead
        id="audience-destinations"
        title="Destinations"
        actions={
        removable ? (
          <DecideDialog
            label="Remove from the platforms"
            tone="danger"
            title={`Remove ${name} from the platforms`}
            sentence="Each platform's list is deleted (Google's is emptied), and with it everyone in it. It stops syncing for good."
            submit="Remove"
            action={removeAudienceAction.bind(null, audienceId, null)}
          />
        ) : undefined
        }
      />
      <Table caption="Destinations" className="growth-lines" embedded stack="line" layout="fixed">
        <THead>
          <Tr>
            <Th>Platform and account</Th>
            <Th width={240}>State</Th>
            <Th width={190}>Size, in its words</Th>
            <Th width={190}>Last sync</Th>
            {manage ? <Th width={56} align="end"><span className="fx-sr-only">Actions</span></Th> : null}
          </Tr>
        </THead>
        <TBody>
          {shown.map((d) => {
            const limits = LIMITS[d.platform];
            const words = d.unreachable && d.state !== "removed" ? `Disconnected: this app can no longer change this list. Remove it in ${limits.company}, or reconnect and remove it here.` : d.state === "failed" ? d.failureDetail : null;
            return (
              <Tr key={d.accountId}>
                <Td>
                  <IdentCell
                    lead={<NetworkMark channel={AD_CHANNEL[d.platform]} size="lg" />}
                    title={d.name}
                    sub={limits.label}
                  />
                </Td>
                <Td>
                  <span className="growth-ads-cell">
                    <StateMark state={destinationMark(d.state)} label={d.released ? DESTINATION_WORDS[d.state] : "Added: waits for the new rules"} />
                    {words ? <span className="growth-ads-problem">{words}</span> : null}
                    {d.state === "failed" && FIXED_ON_ACCOUNTS.has(d.failureKind ?? "") ? (
                      <Link asChild>
                        <NextLink href="/ads#accounts">Fix it on Ad accounts</NextLink>
                      </Link>
                    ) : null}
                  </span>
                </Td>
                <Td>
                  {d.sizeWords ? (
                    <span className="growth-ads-cell">
                      <span>{d.sizeWords}</span>
                      {d.sizeReadAt ? (
                        <span className="growth-muted growth-phone-hide">
                          Read <LocalTime at={d.sizeReadAt} format="relative" />
                        </span>
                      ) : null}
                    </span>
                  ) : (
                    <span className="growth-muted">Not read yet</span>
                  )}
                </Td>
                <Td className="growth-phone-hide">
                  {d.lastRun ? (
                    <span className="growth-ads-cell">
                      <LocalTime at={d.lastRun.at} format="relative" />
                      <span className="growth-muted">{d.lastRun.outcome === "failed" && !d.lastRun.added && !d.lastRun.removed ? "Did not finish" : ran(d.lastRun)}</span>
                    </span>
                  ) : (
                    <span className="growth-muted">Not synced yet</span>
                  )}
                </Td>
                {manage ? (
                  <Td end>
                    {d.state !== "removed" && d.released ? (
                      <DestinationActions
                        name={d.name}
                        dialog={{
                          label: "Remove",
                          tone: "danger",
                          title: `Remove it from ${d.name}`,
                          sentence: `The list is ${d.platform === "google" ? "emptied" : "deleted"} at ${limits.company}, and with it everyone in it. The other destinations go on.`,
                          submit: "Remove",
                          action: removeAudienceAction.bind(null, audienceId, d.accountId),
                        }}
                      />
                    ) : null}
                  </Td>
                ) : null}
              </Tr>
            );
          })}
        </TBody>
      </Table>
    </section>
  );
}

/** A sync that changed nothing and ended well: counted in the section's sentence, not listed. */
const quiet = (r: RunView) => r.outcome === "done" && !r.added && !r.removed && !r.held;

/**
 * The last 30 syncs (DESIGN 3.2): the ones that moved something or did not end well, each with what it added, removed,
 * held and left out; the quiet daily runs are one sentence above them, so a month of zeros is never a wall.
 */
export function RunsCard({ runs }: { runs: RunView[] }) {
  const moved = runs.filter((r) => !quiet(r));
  const still = runs.length - moved.length;
  const last = runs.length === 1 ? "The last sync" : `The last ${n(runs.length)} syncs`;
  const aside = !runs.length
    ? "No sync has run yet."
    : !still
      ? `${last}. Older ones are kept for 400 days.`
      : still === runs.length
        ? `${last} ${runs.length === 1 ? "was" : "were all"} done with nothing to add or remove. Older ones are kept for 400 days.`
        : `Of the last ${n(runs.length)} syncs, ${n(still)} had nothing to add or remove and are not listed. Older ones are kept for 400 days.`;
  const outcomeMark = (r: RunView) => (
    <StateMark state={r.outcome === "done" ? "sent" : r.outcome === "partial" || r.outcome === "guarded" ? "partly" : r.outcome === "failed" ? "failed" : "sending"} label={r.outcome ? (OUTCOME_WORDS[r.outcome] ?? r.outcome) : "Running"} />
  );
  return (
    <section className="growth-stack" aria-labelledby="audience-syncs">
      <SectionHead id="audience-syncs" title="Syncs" aside={aside} />
      {moved.length ? (
        <Table caption="Syncs that changed something" className="growth-lines" embedded stack="line" layout="fixed">
          <THead>
            <Tr>
              <Th>Destination</Th>
              <Th width={130}>When</Th>
              <Th width={90} numeric>Added</Th>
              <Th width={90} numeric>Removed</Th>
              <Th width={80} numeric>Held</Th>
              <Th width={90} numeric>Left out</Th>
              <Th width={190}>Outcome</Th>
            </Tr>
          </THead>
          <TBody>
            {moved.map((r) => (
              <Tr key={r.id}>
                <Td>
                  <IdentCell lead={<NetworkMark channel={AD_CHANNEL[r.platform]} size="md" />} title={r.account} sub={WHY_WORDS[r.why] ?? r.why} />
                </Td>
                <Td>
                  <LocalTime at={r.at} format="relative" />
                </Td>
                <Td numeric label="Added">{n(r.added)}</Td>
                <Td numeric label="Removed">{n(r.removed)}</Td>
                <Td numeric label="Held" className="growth-phone-hide">{n(r.held)}</Td>
                <Td numeric label="Left out" className="growth-phone-hide">{n(r.leftOut)}</Td>
                <Td end>{outcomeMark(r)}</Td>
              </Tr>
            ))}
          </TBody>
        </Table>
      ) : null}
    </section>
  );
}
