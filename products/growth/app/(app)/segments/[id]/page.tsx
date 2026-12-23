import type { Metadata } from "next";
import NextLink from "next/link";
import { notFound } from "next/navigation";
import { enumParam, hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { Chip, buttonClass } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Pagination } from "@/packages/brand/react/Navigation";
import { Alert } from "@/packages/brand/react/Notice";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { CONTACT_SORTS, listContacts } from "@/lib/audience/contacts";
import { LIST_PAGE } from "@/lib/list-page";
import { KIND_WORDS } from "@/lib/audience/rules/words";
import { frozenName, openSegment, topicNames } from "@/lib/audience/segments";
import { listTopics } from "@/lib/audience/topics";
import { count } from "@/lib/audience/words";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { archiveContactsAction, changeMatchingAction, subscribePickedAction, tagPickedAction } from "../../contacts/actions";
import { ContactFilters } from "../../contacts/ContactFilters";
import { ContactRows } from "../../contacts/ContactRows";
import { ContactsTable } from "../../contacts/ContactsTable";
import { archiveSegmentAction, freezeSegmentAction, restoreSegmentAction } from "../actions";
import { RulesView } from "../RulesView";
import { EditSegment, NewSegment } from "../SegmentEditor";
import { ArchiveSegment, FreezeSegment, RestoreSegment } from "../SegmentActions";
import { PageHead } from "@/components/shell/PageHead";

export const metadata: Metadata = { title: "Segment" };
export const dynamic = "force-dynamic";

export default async function SegmentPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const query = await searchParams;
  // No segment has the id `new`.
  if (id === "new") return <NewSegment user={user} query={query} />;
  const db = getDb();
  const segment = await openSegment(db, id);
  if (!segment) notFound();
  if (query.edit && !segment.archivedAt) return <EditSegment user={user} segment={segment} />;
  const q = textParam(query.q)?.trim() || undefined;
  const sort = enumParam(query.sort, CONTACT_SORTS, "newest");
  const [page, topics, names] = await Promise.all([
    listContacts(db, { filter: { segment: id, q }, sort, after: textParam(query.after), before: textParam(query.before), limit: LIST_PAGE }),
    listTopics(db),
    topicNames(db),
  ]);
  const live = !segment.archivedAt;
  const own = { q, sort: sort === "newest" ? undefined : sort };
  const at = Math.max(0, Number(textParam(query.at) ?? 0) || 0);
  const shown = "error" in page ? 0 : page.rows.length;
  const base = `/segments/${id}`;

  // A tool's name is stored to start a sentence ("Your agent"); here it sits mid-sentence.
  const by = segment.createdBy ? segment.createdBy.replace(/^Your /, "your ") : "someone no longer here";
  const made = (
    <p className="growth-muted growth-small">
      {KIND_WORDS[segment.kind].sentence} Made by {by}, changed <LocalTime at={segment.updatedAt} format="relative" />
      {segment.frozenFrom ? (
        <>
          , frozen from{" "}
          <Link asChild>
            <NextLink href={`/segments/${segment.frozenFrom.id}`}>{segment.frozenFrom.name}</NextLink>
          </Link>
        </>
      ) : null}
      {live ? null : <>. It held {count(segment.count, "contact", "contacts")} when archived</>}.
    </p>
  );

  return (
    <>
      <PageHead composition="record"
        back={{ href: "/segments", label: "Segments" }}
        title={segment.name}
        description={segment.description ?? segment.sentence}
        state={
          <span className="growth-chips">
            <Chip tone={segment.kind === "frozen" ? "info" : "accent"} title={KIND_WORDS[segment.kind].sentence}>
              {KIND_WORDS[segment.kind].label}
            </Chip>
            {segment.archivedAt ? <Chip tone="quiet">Archived</Chip> : null}
          </span>
        }
        actions={
          live ? (
            <>
              {segment.kind === "dynamic" ? <FreezeSegment segmentId={id} name={segment.name} frozenName={frozenName(segment.name)} freeze={freezeSegmentAction} /> : null}
              {canManage(user) ? (
                <a className={buttonClass({ variant: "secondary" })} href={hrefWith("/api/contacts/export", { segment: id })} download>
                  <Icon name="download" /> Export
                </a>
              ) : null}
              <ArchiveSegment segmentId={id} name={segment.name} archive={archiveSegmentAction} />
              <NextLink className={buttonClass({ variant: "primary" })} href={`${base}?edit=1`}>
                <Icon name="pencil" /> Edit
              </NextLink>
            </>
          ) : (
            <RestoreSegment segmentId={id} name={segment.name} restore={restoreSegmentAction} />
          )
        }
      />
      <div className="growth-body">
        <div className="growth-stack-tight growth-segment-about">
          {segment.rules && segment.rules.rules.some((n) => "rules" in n) ? <RulesView rules={segment.rules} topic={names} /> : null}
          {made}
        </div>
        {"error" in page ? (
          <Alert tone="warning" title="These contacts could not be listed" action={<NextLink href={base}>Start from the first page</NextLink>}>
            {page.error}
          </Alert>
        ) : (
          <ContactsTable
            ids={page.rows.map((r) => r.id)}
            topics={topics.map((t) => ({ id: t.id, name: t.name }))}
            archived={false}
            tag={tagPickedAction.bind(null, id)}
            subscription={subscribePickedAction.bind(null, id)}
            archive={archiveContactsAction}
            matching={{ total: page.total ?? 0, params: { segment: id, ...(q ? { q } : {}) }, change: changeMatchingAction }}
            footer={
              page.next || page.prev ? (
                <Pagination
                  from={shown ? at + 1 : 0}
                  to={at + shown}
                  total={page.total ?? undefined}
                  prevHref={page.prev ? hrefWith(base, { ...own, before: page.prev, at: Math.max(0, at - LIST_PAGE) || undefined }) : null}
                  nextHref={page.next ? hrefWith(base, { ...own, after: page.next, at: at + shown }) : null}
                />
              ) : undefined
            }
            toolbar={
              <ToolbarBand label="Find contacts in this segment">
                <ContactFilters q={q ?? ""} values={{}} sort={sort} matching={count(page.total ?? 0, "contact", "contacts")} />
              </ToolbarBand>
            }
          >
            <ContactRows
              rows={page.rows}
              topics={topics}
              empty={q ? { title: "No contact matches", hint: "Change the search to see more." } : { title: "Nobody is in this segment now", hint: "Edit its rules, or add contacts who match them." }}
            />
          </ContactsTable>
        )}
      </div>
    </>
  );
}
