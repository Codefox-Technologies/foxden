import type { Metadata } from "next";
import NextLink from "next/link";
import { textParam } from "@codefox/shared/list/params.ts";
import { Chip, buttonClass } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Icon } from "@/packages/brand/react/icons";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { Count, ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { KIND_WORDS } from "@/lib/audience/rules/words";
import { listSegments } from "@/lib/audience/segments";
import { count, faceName } from "@/lib/audience/words";
import { requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { PageHead } from "@/components/shell/PageHead";
import { peopleCounts, peopleFigures, segmentFaces } from "@/lib/audience/head";
import { AvatarStack } from "@/packages/brand/react/Avatar";
import "@/components/audience/audience.css";

export const metadata: Metadata = { title: "Segments" };
export const dynamic = "force-dynamic";

export default async function SegmentsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requirePageUser();
  const archived = textParam((await searchParams).show) === "archived";
  const [segments, figures] = await Promise.all([listSegments(getDb(), { archived }), peopleFigures(getDb())]);
  const faces = archived ? new Map<string, Array<{ id: string; name: string }>>() : await segmentFaces(getDb(), segments.map((s) => s.id));

  // The oldest count on the page, so "Counted" never claims a fresher one than a row has.
  const counted = archived ? null : segments.reduce<Date | null>((at, s) => (s.countedAt && (!at || s.countedAt < at) ? s.countedAt : at), null);

  const newSegment = (
    <NextLink className={buttonClass({ variant: "primary" })} href="/segments/new">
      <Icon name="plus" /> New segment
    </NextLink>
  );

  return (
    <>
      <PageHead
        counts={peopleCounts(figures)}
        title="Segments"
        description="Named groups of contacts to send to, kept up to date unless frozen."
        // On an empty page the empty state offers New segment: one primary action, not two.
        actions={segments.length === 0 && !archived ? undefined : newSegment}
      />
      <div className="growth-body">
        {segments.length === 0 && !archived ? (
          <EmptyState
            headingLevel={2}
            title="No segments yet"
            hint="Say which contacts you mean in a few rules, such as a tag, a topic they subscribed to or where they live, and keep it. Or filter the Contacts list and save what it shows."
            action={newSegment}
          />
        ) : (
          <Table
            caption="Segments"
            stack="line"
            layout="fixed"
            toolbar={
              <ToolbarBand label="Which segments">
                <SegmentedLinks
                  label="Show"
                  size="sm"
                  value={archived ? "archived" : "live"}
                  href={(v) => (v === "archived" ? "/segments?show=archived" : "/segments")}
                  options={[
                    { value: "live", label: "In use" },
                    { value: "archived", label: "Archived" },
                  ]}
                />
                <span className="fx-toolbar-grow" />
                {counted ? (
                  <span className="growth-muted growth-small">
                    Counted <LocalTime at={counted} format="relative" />
                  </span>
                ) : (
                  <Count>{count(segments.length, "segment", "segments")}</Count>
                )}
              </ToolbarBand>
            }
          >
            <THead>
              <Tr>
                <Th>Segment</Th>
                <Th width={260}>{archived ? "When archived" : "Contacts"}</Th>
                <Th width={150}>Changed</Th>
              </Tr>
            </THead>
            <TBody>
              {segments.length === 0 ? (
                <TableEmpty columns={3} title="No archived segments" hint="A segment you archive is kept here, readable." />
              ) : (
                segments.map((s) => (
                  <Tr key={s.id} href={`/segments/${s.id}`}>
                    <Td>
                      <IdentCell
                        title={
                          <Link asChild>
                            <NextLink href={`/segments/${s.id}`}>{s.name}</NextLink>
                          </Link>
                        }
                        titleText={s.name}
                        sub={s.sentence}
                        mark={
                          s.kind === "frozen" ? (
                            <Chip size="sm" tone="info" title={KIND_WORDS.frozen.label}>
                              {KIND_WORDS.frozen.label}
                            </Chip>
                          ) : undefined
                        }
                      />
                    </Td>
                    <Td end label={archived ? "When archived" : undefined}>
                      <span className="growth-chips">
                        {faces.get(s.id)?.length ? <span className="growth-seg-faces"><AvatarStack people={faces.get(s.id)!.slice(0, 3).map((p) => ({ name: faceName(p.name), person: p.id }))} max={3} /></span> : null}
                        <strong>{count(s.count, "contact", "contacts")}</strong>
                      </span>
                    </Td>
                    <Td label="Changed">
                      <LocalTime at={s.updatedAt} format="relative" />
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
