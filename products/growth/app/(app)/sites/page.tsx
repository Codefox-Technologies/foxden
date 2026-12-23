import type { Metadata } from "next";
import NextLink from "next/link";
import { textParam } from "@codefox/shared/list/params.ts";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { PageHead } from "@/components/shell/PageHead";
import { StateMark } from "@/components/moments/StateMark";
import { WaitingForYou } from "@/components/outward/WaitingForYou";
import { AddSite } from "@/components/sites/AddSite";
import { siteStateMark } from "@/components/sites/states";
import { count } from "@/lib/audience/words";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { waitingLooks } from "@/lib/home/brief";
import { waitingForPeople } from "@/lib/outward/registry";
import { lastSeenAt, listSites } from "@/lib/sites/sites";
import { SITE_COPY } from "@/lib/sites/words";
import { HEAD } from "@/lib/brand/head";
import { createSiteAction } from "./actions";

export const metadata: Metadata = { title: "On your site" };
export const dynamic = "force-dynamic";

export default async function SitesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const archived = textParam((await searchParams).show) === "archived";
  const db = getDb();
  const [sites, waiting] = await Promise.all([listSites(db, archived ? { state: "archived" } : {}), waitingForPeople(db, user, "site")]);
  const looks = await waitingLooks(db, waiting);
  const manage = canManage(user);
  const empty = sites.length === 0 && !archived;
  const add = manage ? <AddSite action={createSiteAction} primary /> : undefined;

  return (
    <>
      <PageHead title="On your site" description="Your forms and guides on your own website, from one line you paste in. The same line counts its visits." actions={empty ? undefined : add} />
      <div className="growth-body">
        <WaitingForYou items={waiting} looks={looks} />
        {empty ? (
          <EmptyState
            headingLevel={2}
            title="No website yet"
            hint={manage ? "Show your forms and guides on your website." : `A person who can manage ${HEAD.place} adds your website.`}
            action={manage ? <AddSite action={createSiteAction} label="Add your site" /> : undefined}
          />
        ) : (
          <Table
            caption="Your websites"
            stack="line" className="growth-lined"
            layout="fixed"
            toolbar={
              <ToolbarBand label="Which sites">
                <SegmentedLinks
                  label="Show"
                  size="sm"
                  value={archived ? "archived" : "current"}
                  href={(v) => (v === "archived" ? "/sites?show=archived" : "/sites")}
                  options={[
                    { value: "current", label: "Sites" },
                    { value: "archived", label: "Archived" },
                  ]}
                />
              </ToolbarBand>
            }
          >
            <THead>
              <Tr>
                <Th>Site</Th>
                <Th width={160}>State</Th>
                <Th width={250}>Shows</Th>
                <Th width={150} align="end">Last seen</Th>
              </Tr>
            </THead>
            <TBody>
              {sites.length === 0 ? (
                <TableEmpty columns={4} title="No archived sites" hint="Archived sites are kept here." />
              ) : (
                sites.map((s) => {
                  const seen = lastSeenAt(s);
                  const pieces = [s.formIds.length ? count(s.formIds.length, "form", "forms") : "", s.guideIds.length ? count(s.guideIds.length, "guide", "guides") : ""].filter(Boolean).join(" and ");
                  return (
                    <Tr key={s.id} href={`/sites/${s.id}`}>
                      <Td>
                        <IdentCell
                          title={
                            <Link asChild>
                              <NextLink href={`/sites/${s.id}`}>{s.name}</NextLink>
                            </Link>
                          }
                          titleText={s.name}
                          sub={s.origins.map((o) => o.replace(/^https?:\/\//, "")).join(", ")}
                        />
                      </Td>
                      <Td>
                        <span className="growth-chips">
                          <StateMark {...siteStateMark(s.state, user.kind !== "agent" && canManage(user))} />
                          {s.changeWaits ? <StateMark state="waiting" label="Change waits" /> : null}
                        </span>
                      </Td>
                      <Td>
                        {pieces || s.popupOn ? (
                          <span>
                            {pieces}
                            {pieces && s.popupOn ? ", and " : ""}
                            {s.popupOn ? (pieces ? "its pop-up" : "Its pop-up") : ""}
                          </span>
                        ) : (
                          <span className="growth-muted">Nothing yet</span>
                        )}
                      </Td>
                      <Td end align="end">
                        {seen ? (
                          <span className="growth-muted growth-seen">
                            Seen <LocalTime at={seen} format="relative" />
                          </span>
                        ) : (
                          <span className="growth-muted">{SITE_COPY.notSeen}</span>
                        )}
                      </Td>
                    </Tr>
                  );
                })
              )}
            </TBody>
          </Table>
        )}
      </div>
    </>
  );
}
