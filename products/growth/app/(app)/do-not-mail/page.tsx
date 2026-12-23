import type { Metadata } from "next";
import { enumParam, hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { Chip } from "@/packages/brand/react/controls";
import { LinkSentence, type LinkSentencePart } from "@/packages/brand/react/LinkSentence";
import { ServiceMark, hasServiceMark } from "@/packages/brand/react/ServiceMark";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Pagination } from "@/packages/brand/react/Navigation";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { listSuppressions, suppressionCounts } from "@/lib/audience/suppressions";
import { LIST_PAGE } from "@/lib/list-page";
import { count, figure, REASON_COPY, SUPPRESSION_REASONS } from "@/lib/audience/words";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { addSuppressionAction, removeSuppressionAction } from "./actions";
import { AddSuppression, DoNotMailFilters, SuppressionActions } from "./DoNotMailControls";
import { fennecPeer } from "@/lib/config/env";
import { PageHead } from "@/components/shell/PageHead";
import "@/components/audience/audience.css";
import { peopleCounts, peopleFigures } from "@/lib/audience/head";

export const metadata: Metadata = { title: "Do not mail" };
export const dynamic = "force-dynamic";

/** A position on the list as the address carries it: `<time>|<address>`. */
const writePos = (p: { at: string; email: string }) => `${p.at}|${p.email}`;
function readPos(raw: string | undefined): { at: string; email: string } | null {
  if (!raw) return null;
  const at = raw.indexOf("|");
  if (at < 0) return null;
  const time = raw.slice(0, at);
  return Number.isNaN(Date.parse(time)) ? null : { at: time, email: raw.slice(at + 1) };
}

/**
 * Anyone may add an address; taking one off is for a person who can manage Growth (never an agent, for a bounce
 * or a complaint).
 */
export default async function DoNotMailPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const params = await searchParams;
  const q = textParam(params.q)?.trim() ?? "";
  const reason = enumParam(params.reason, SUPPRESSION_REASONS);
  const db = getDb();
  const [list, counts, figures] = await Promise.all([listSuppressions(db, { q, reason, after: readPos(textParam(params.after)), before: readPos(textParam(params.before)), limit: LIST_PAGE }), suppressionCounts(db), peopleFigures(db)]);
  const manager = canManage(user);
  // Fennec's reason only while the link is on or the list still holds one: the filter and the tiles say the
  // same.
  const reasons = SUPPRESSION_REASONS.filter((r) => r !== "fennec" || fennecPeer() !== null || (counts.byReason[r] ?? 0) > 0);
  // Where this page starts, for the pager's words only: it rides the address beside the cursor.
  const from = Math.max(0, Number(textParam(params.at) ?? 0) || 0);

  const why: Record<string, string> = { unsubscribed: "unsubscribed", bounced: "bounced", complained: "marked as spam", manual: "added by hand", fennec: "unsubscribed in Customers" };
  const held = reasons.filter((r) => (counts.byReason[r] ?? 0) > 0).sort((a, b) => (counts.byReason[b] ?? 0) - (counts.byReason[a] ?? 0));
  const said: LinkSentencePart[] = [`${count(counts.total, "address", "addresses")} never mailed${held.length ? ": " : "."}`];
  held.forEach((r, i) => {
    if (i > 0) said.push(i === held.length - 1 ? " and " : ", ");
    said.push({ href: hrefWith("/do-not-mail", { reason: reason === r ? undefined : r }), count: counts.byReason[r] ?? 0, words: why[r] ?? REASON_COPY[r].toLowerCase() });
  });
  if (held.length) said.push(".");
  // The list's count, or one reason's, never a search's (it is read a page at a time).
  const total = q ? undefined : reason ? (counts.byReason[reason] ?? 0) : counts.total;

  // Only when the page holds more than one service: one mark on every row says nothing.
  const services = new Set(list.rows.map((r) => (r.note ? /^([A-Za-z][\w. ]{1,30}): \d{3}/.exec(r.note)?.[1]?.toLowerCase() : undefined)).filter(Boolean));
  const marks = services.size > 1;
  return (
    <>
      <PageHead
        counts={peopleCounts(figures)}
        title="Do not mail"
        description={<LinkSentence as="span" size="body" className="growth-tallies" parts={said} />}
        actions={<AddSuppression action={addSuppressionAction} />}
      />
      <div className="growth-body">
        <Table
          caption="Addresses never mailed"
          stack="line"
          layout="fixed"
          toolbar={
            <ToolbarBand label="Find addresses">
              <DoNotMailFilters
                q={q}
                reason={reason ?? ""}
                reasons={reasons.map((r) => ({ value: r, label: REASON_COPY[r], hint: figure(counts.byReason[r] ?? 0) }))}
                matching={reason || q ? `${count(list.rows.length + (list.next ? 1 : 0), "match", "matches")}${list.next ? " or more" : ""}` : undefined}
              />
            </ToolbarBand>
          }
          footer={
            list.next || list.prev ? (
              <Pagination
                from={list.rows.length ? from + 1 : 0}
                to={from + list.rows.length}
                total={total}
                prevHref={list.prev ? hrefWith("/do-not-mail", { q, reason, before: writePos(list.prev), at: Math.max(0, from - LIST_PAGE) || undefined }) : null}
                nextHref={list.next ? hrefWith("/do-not-mail", { q, reason, after: writePos(list.next), at: from + list.rows.length }) : null}
              />
            ) : undefined
          }
        >
          <THead>
            <Tr>
              <Th>Address</Th>
              <Th width={170}>Why</Th>
              <Th width={150}>Since</Th>
              <Th width={64}>
                <span className="fx-sr-only">Actions</span>
              </Th>
            </Tr>
          </THead>
          <TBody>
            {list.rows.length === 0 ? (
              <TableEmpty
                columns={4}
                filtered={Boolean(q || reason)}
                title={q || reason ? "No address matches" : "Nobody is on the list"}
                hint={q || reason ? "Change the search or the filter." : "When someone unsubscribes, or an address bounces, it lands here and is never mailed again."}
              />
            ) : (
              list.rows.map((r) => (
                <Tr key={r.email}>
                  <Td>
                    <IdentCell title={r.email} sub={r.lift.words ?? (r.note ? <ProviderNote note={r.note} mark={marks} /> : (r.byName ? `Added by ${r.byName}` : r.source === "import" ? "From an import" : r.source === "erase" ? "Kept when its contact was erased" : r.source === "provider" ? "Reported by the mail service" : undefined))} />
                  </Td>
                  <Td label="Why">
                    <Chip size="sm" tone={r.reason === "bounced" || r.reason === "complained" ? "danger" : "quiet"}>
                      {r.reasonLabel}
                    </Chip>
                  </Td>
                  <Td label="Since">
                    <LocalTime at={r.createdAt} format="date" />
                  </Td>
                  <Td end>
                    <SuppressionActions email={r.email} reason={r.reason} canRemove={manager && (r.reason !== "fennec" || r.lift.fennecHasNobody)} remove={removeSuppressionAction} />
                  </Td>
                </Tr>
              ))
            )}
          </TBody>
        </Table>
      </div>
    </>
  );
}

const STATUS_WORDS: Record<string, string> = {
  "5.1.1": "The address does not exist",
  "5.1.10": "The address does not exist",
  "5.2.1": "The mailbox is turned off",
  "5.2.2": "The mailbox is full",
  "5.4.1": "Their server refused it",
  "5.7.1": "Their server refused it",
};

/** The raw reply of the mail service stays in the title, for whoever needs it. */
function ProviderNote({ note, mark }: { note: string; mark: boolean }) {
  const m = /^([A-Za-z][\w. ]{1,30}): (\d{3})(?: (\d\.\d{1,3}\.\d{1,3}))? ?(.*)$/.exec(note);
  if (!m) return <>{note}</>;
  const service = m[1]!.toLowerCase().replace(/[^a-z]/g, "");
  const words = (m[3] && STATUS_WORDS[m[3]]) || m[4] || note;
  return (
    <span className="growth-provider-note" title={note}>
      {mark && hasServiceMark(service) ? <ServiceMark service={service} size={14} /> : null}
      {hasServiceMark(service) ? `${words}` : `${m[1]}: ${words}`}
    </span>
  );
}
