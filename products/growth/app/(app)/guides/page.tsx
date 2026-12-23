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
import { NewGuideButton } from "@/components/guides/NewGuideButton";
import { GuideThumb } from "@/components/guides/GuideThumb";
import { guideStateMark } from "@/components/guides/states";
import { count, figure } from "@/lib/audience/words";
import { createGuideAction } from "./actions";
import { requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { listGuides } from "@/lib/guides/guides";
import { shownPlaces } from "@/lib/guides/shown";
import { guideFigures } from "@/lib/guides/requests";
import { fileWords } from "@/lib/guides/words";
import { waitingLooks } from "@/lib/home/brief";
import { waitingForPeople } from "@/lib/outward/registry";

export const metadata: Metadata = { title: "Guides" };
export const dynamic = "force-dynamic";

export default async function GuidesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const archived = textParam((await searchParams).show) === "archived";
  const db = getDb();
  const [guides, waiting] = await Promise.all([listGuides(db, archived ? { state: "archived" } : {}), waitingForPeople(db, user, "guide")]);
  const [looks, figures, shown] = await Promise.all([waitingLooks(db, waiting), guideFigures(db, guides.map((g) => g.id), 30), shownPlaces(db, guides.map((g) => g.id))]);
  const newGuide = <NewGuideButton action={createGuideAction} />;
  const empty = guides.length === 0 && !archived;
  const month = [...figures.values()].reduce((t, f) => ({ requests: t.requests + f.requests, downloaded: t.downloaded + f.downloaded }), { requests: 0, downloaded: 0 });
  // One guide holding every request says its figures on its row alone: the head would say them again.
  const busy = [...figures.values()].filter((f) => f.requests > 0).length;
  const description = month.requests && busy > 1
    ? `${count(month.requests, "request", "requests")} in the last 30 days, ${figure(month.downloaded)} of them downloaded.`
    : "A guide, a checklist or a price book people get by email when they give their address.";

  return (
    <>
      <PageHead title="Guides" description={description} actions={empty ? undefined : newGuide} />
      <div className="growth-body">
        <WaitingForYou items={waiting} looks={looks} />
        {empty ? (
          <EmptyState
            headingLevel={2}
            title="No guides yet"
            hint="Offer a file in exchange for an address."
            action={newGuide}
          />
        ) : (
          <Table
            caption="Guides"
            stack="line" className="growth-lined"
            layout="fixed"
            toolbar={
              <ToolbarBand label="Which guides">
                <SegmentedLinks
                  label="Show"
                  className="growth-list-filter"
                  size="sm"
                  value={archived ? "archived" : "current"}
                  href={(v) => (v === "archived" ? "/guides?show=archived" : "/guides")}
                  options={[
                    { value: "current", label: "Guides" },
                    { value: "archived", label: "Archived" },
                  ]}
                />
              </ToolbarBand>
            }
          >
            <THead>
              <Tr>
                <Th>Guide</Th>
                <Th width={200}>State</Th>
                <Th width={150}>Last 30 days</Th>
                <Th width={120}>Shown on</Th>
                <Th width={120} align="end" className="growth-col-wide">Changed</Th>
              </Tr>
            </THead>
            <TBody>
              {guides.length === 0 ? (
                <TableEmpty columns={5} title="No archived guides" hint="A guide you archive is kept here with its files." />
              ) : (
                guides.map((g) => (
                  <Tr key={g.id} href={`/guides/${g.id}`}>
                    <Td>
                      <IdentCell
                        lead={<GuideThumb cover={g.cover || null} type={g.file?.type ?? null} />}
                        title={
                          <Link asChild>
                            <NextLink href={`/guides/${g.id}`}>{g.name}</NextLink>
                          </Link>
                        }
                        titleText={g.name}
                        sub={g.file ? fileWords(g.file.type, g.file.bytes) : undefined}
                      />
                    </Td>
                    <Td>
                      <span className="growth-chips">
                        <StateMark {...guideStateMark(g.state, user.kind !== "agent", g.switchedOffAt)} />
                        {g.changeWaits ? <StateMark state="waiting" label="Change waits" /> : null}
                      </span>
                    </Td>
                    <Td label="Last 30 days">
                      {(() => {
                        const f = figures.get(g.id);
                        if (!f?.requests) return <span className="growth-muted">None</span>;
                        return (
                          <span className="growth-stack-tight">
                            <span>{count(f.requests, "request", "requests")}</span>
                            <span className="growth-muted">{figure(f.downloaded)} downloaded</span>
                          </span>
                        );
                      })()}
                    </Td>
                    <Td label="Shown on">
                      {(() => {
                        const c = shown.get(g.id);
                        if (!c?.all) return <span className="growth-muted">Not yet</span>;
                        const where = [c.pages ? count(c.pages, "page", "pages") : "", c.posts ? count(c.posts, "place on the blog", "places on the blog") : "", c.sites ? count(c.sites, "website", "websites") : ""].filter(Boolean).join(", ");
                        return (
                          <Link asChild>
                            <NextLink href={`/guides/${g.id}?show=requests`} title={where}>
                              {count(c.all, "place", "places")}
                            </NextLink>
                          </Link>
                        );
                      })()}
                    </Td>
                    <Td end align="end" className="growth-col-wide">
                      <LocalTime at={g.updatedAt} format="relative" />
                    </Td>
                  </Tr>
                ))
              )}
            </TBody>
          </Table>
        )}
      </div>
    </>
  );
}
