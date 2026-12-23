import NextLink from "next/link";
import { hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { Link } from "@/packages/brand/react/Link";
import { Pagination } from "@/packages/brand/react/Navigation";
import { Alert } from "@/packages/brand/react/Notice";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { UrlDrawer } from "@/components/shell/UrlDrawer";
import { figure, NOT_MAILABLE_COPY } from "@/lib/audience/words";
import { audienceGroup, audienceSplit, type CampaignView } from "@/lib/campaigns/campaigns";
import { audienceWords, SPLIT_GROUPS } from "@/lib/campaigns/words";
import { getDb } from "@/lib/db/client";
import { LIST_PAGE } from "@/lib/list-page";

export async function AudienceGroup({ campaign, query }: { campaign: CampaignView; query: Record<string, string | string[] | undefined> }) {
  const group = SPLIT_GROUPS.find((g) => g.key === textParam(query.group));
  if (!group) return null;
  const key = group.key;
  const base = `/campaigns/${campaign.id}`;
  const db = getDb();
  const at = Math.max(0, Number(textParam(query.at) ?? 0) || 0);
  const [split, rows] = await Promise.all([
    audienceSplit(db, campaign),
    audienceGroup(db, campaign, key, { after: textParam(query.cursor) ?? null, before: textParam(query.before) ?? null, limit: LIST_PAGE }),
  ]);
  const total = "error" in split ? 0 : split.groups[key];
  const answer = key === "receive" ? "Gets it" : "Why not";
  return (
    <UrlDrawer title={`${group.label}: ${figure(total)}`} subtitle={`${audienceWords(campaign)}. Counted now.`} closeHref={base}>
      {"error" in rows ? (
        <Alert tone="info">{rows.error}</Alert>
      ) : (
        <Table
          caption={group.label}
          embedded
          stack
          layout="fixed"
          footer={
            rows.next || rows.prev ? (
              <Pagination
                from={rows.rows.length ? at + 1 : 0}
                to={at + rows.rows.length}
                total={total}
                prevHref={rows.prev ? hrefWith(base, { group: key, before: rows.prev, at: Math.max(0, at - LIST_PAGE) || undefined }) : null}
                nextHref={rows.next ? hrefWith(base, { group: key, cursor: rows.next, at: at + rows.rows.length }) : null}
              />
            ) : undefined
          }
        >
          <THead>
            <Tr>
              <Th>Contact</Th>
              <Th>{answer}</Th>
            </Tr>
          </THead>
          <TBody>
            {rows.rows.length === 0 ? (
              <TableEmpty columns={2} title="Nobody in this group" hint="A person joins it as the audience changes, until the email goes." />
            ) : (
              rows.rows.map((r) => (
                <Tr key={r.contactId} href={`/contacts/${r.contactId}`}>
                  <Td>
                    <IdentCell
                      title={
                        <Link asChild>
                          <NextLink href={`/contacts/${r.contactId}`}>{r.name ?? r.email}</NextLink>
                        </Link>
                      }
                      titleText={r.name ?? r.email}
                      sub={r.name ? r.email : undefined}
                    />
                  </Td>
                  <Td label={answer}>
                    <span className="growth-muted">
                      {r.why ? (r.why === "no_address" ? "Their address is not one mail can go to." : NOT_MAILABLE_COPY[r.why]) : "Yes"}
                      {r.suppression ? ` (${r.suppression})` : ""}
                    </span>
                  </Td>
                </Tr>
              ))
            )}
          </TBody>
        </Table>
      )}
    </UrlDrawer>
  );
}
