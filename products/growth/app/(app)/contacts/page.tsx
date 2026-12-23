import type { Metadata } from "next";
import NextLink from "next/link";
import { hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { buttonClass } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import type { FilterFacet } from "@/packages/brand/react/Filter";
import { Icon } from "@/packages/brand/react/icons";
import { Alert } from "@/packages/brand/react/Notice";
import { Pagination } from "@/packages/brand/react/Navigation";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { AutoRefresh } from "@/packages/brand/react/AutoRefresh";
import { HEAD } from "@/lib/brand/head";
import { fennecSource } from "@/lib/fennec/link";
import { linked } from "@/lib/fennec/state";
import { SOURCE_WORDS } from "@/lib/fennec/words";
import { fennecPeer } from "@/lib/config/env";
import { filterFromParams, listContacts, paramsOfFilter, tagsInUse } from "@/lib/audience/contacts";
import { LIST_PAGE } from "@/lib/list-page";
import { segmentChoices } from "@/lib/audience/segments";
import { listForms } from "@/lib/forms/forms";
import { listTopics } from "@/lib/audience/topics";
import { CONTACT_SOURCES, count, figure, SOURCE_COPY, STATE_COPY } from "@/lib/audience/words";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { recentChanges } from "@/lib/audience/bulk";
import { importName, importsPage } from "@/lib/audience/imports";
import { IMPORT_LIMITS } from "@/lib/audience/lists";
import { peopleCounts, peopleFigures } from "@/lib/audience/head";
import { LinkSentence, type LinkSentencePart } from "@/packages/brand/react/LinkSentence";
import { ContactChanges } from "./ContactChanges";
import { getDb } from "@/lib/db/client";
import { addContactAction, archiveContactsAction, changeMatchingAction, subscribePickedAction, subscriptionAction, tagContactsAction, tagPickedAction } from "./actions";
import { AddContact } from "./AddContact";
import { ImportList } from "./ImportList";
import { ContactFilters } from "./ContactFilters";
import { ContactRows } from "./ContactRows";
import { ContactsTable } from "./ContactsTable";
import { PageHead } from "@/components/shell/PageHead";
import { liveModel } from "@/lib/scoring/live";

export const metadata: Metadata = { title: "Contacts" };
export const dynamic = "force-dynamic";

/** A keyset page at a time, never by offset. Export is for a person who can manage Growth. */
export default async function ContactsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const params = await searchParams;
  const { filter, sort } = filterFromParams(params);
  const db = getDb();
  const scoring = await liveModel(db);
  const [page, topics, tags, segments, forms, changes, figures, lists] = await Promise.all([
    listContacts(db, { filter, sort, after: textParam(params.after), before: textParam(params.before), limit: LIST_PAGE }),
    listTopics(db),
    tagsInUse(db),
    segmentChoices(db),
    listForms(db),
    recentChanges(db, user.id),
    peopleFigures(db),
    importsPage(db, { limit: 8 }),
  ]);
  const fennecOn = fennecPeer() !== null;
  const filtered = Object.values(paramsOfFilter(filter, "newest")).some(Boolean);
  const own = paramsOfFilter(filter, sort);

  const facets: FilterFacet[] = [
    {
      name: "topic",
      label: "Subscription",
      layout: topics.length > 3 ? "list" : "chips",
      options: topics.flatMap((t) =>
        (["subscribed", "unsubscribed", "none"] as const).map((state) => ({ value: `${t.id}:${state}`, label: `${t.name}: ${STATE_COPY[state].toLowerCase()}` })),
      ),
    },
    { name: "tag", label: "Tag", options: tags.map((t) => ({ value: t.tag, label: t.tag, hint: figure(t.contacts) })) },
    // Fennec is named only where the link to it is on: running alone, Growth says nothing of it.
    { name: "source", label: "How they arrived", options: CONTACT_SOURCES.filter((s) => s !== "fennec" || fennecOn).map((s) => ({ value: s, label: SOURCE_COPY[s] })) },
    ...(fennecOn
      ? [{ name: "origin", label: "Managed in", options: [{ value: "growth", label: HEAD.place }, { value: "fennec", label: "Customers" }] }]
      : []),
    {
      name: "dnm",
      label: "Do not mail",
      options: [
        { value: "yes", label: "On the list" },
        { value: "no", label: "Not on it" },
      ],
    },
    {
      name: "ads",
      label: "Ads",
      options: [
        { value: "yes", label: "Said yes" },
        { value: "no", label: "Said no" },
        { value: "not_asked", label: "Not asked" },
      ],
    },
    { name: "added", label: "Added", options: [], entry: { kind: "date" } },
    { name: "segment", label: "Segment", layout: segments.length > 12 ? "list" : "chips", options: segments.map((g) => ({ value: g.id, label: g.name, hint: figure(g.count) })) },
    ...(forms.length ? [{ name: "form", label: "Signed up through", options: forms.map((f) => ({ value: f.id, label: f.name, hint: figure(f.stats.confirmed) })) }] : []),
    ...(scoring
      ? [
          { name: "score", label: "Score", options: [], entry: { kind: "number" as const } },
          ...(scoring.model.thresholds.length ? [{ name: "band", label: "Score threshold", options: scoring.model.thresholds.map((t) => ({ value: t.id, label: `${t.name} or above` })) }] : []),
        ]
      : []),
    { name: "archived", label: "Show", options: [{ value: "yes", label: "Archived contacts" }] },
  ];
  const bring = {
    maxBytes: IMPORT_LIMITS.bytes,
    maxRows: IMPORT_LIMITS.rows,
    recent: lists.rows.map((l) => ({ id: l.id, name: importName(l), state: l.state, at: l.createdAt, by: l.byName, cameTo: cameTo(l) })),
    open: textParam(params.import) === "1",
  };
  // Not offered on a segment: one is never built on another.
  const saveAsSegment = filtered && !filter.segment && !filter.ads ? hrefWith("/segments/new", paramsOfFilter(filter, "newest")) : null;

  // With no contact at all, the empty state offers Import and Add a contact: the head carries no actions of its
  // own.
  const none = !("error" in page) && page.rows.length === 0 && !filtered && !page.prev;
  const widest = topics.filter((t) => !t.archivedAt && t.subscribed > 0).sort((a, b) => b.subscribed - a.subscribed)[0];
  const parts: LinkSentencePart[] = [];
  if (figures.joined) parts.push({ href: hrefWith("/contacts", { added: `${figures.joinedFrom}..` }), count: figures.joined, words: "joined this week" });
  if (widest) parts.push({ href: hrefWith("/contacts", { topic: `${widest.id}:subscribed` }), count: widest.subscribed, words: `subscribed to ${widest.name}` });
  if (figures.doNotMail) parts.push({ href: "/do-not-mail", count: figures.doNotMail, words: figures.doNotMail === 1 ? "is on Do not mail" : "are on Do not mail" });
  const sentence: LinkSentencePart[] = [];
  parts.forEach((part, i) => sentence.push(...(i === 0 ? [] : [i === parts.length - 1 ? ", and " : ", "]), part));
  if (parts.length) sentence.push(".");
  const header = (
    <PageHead
      title="Contacts"
      counts={peopleCounts(figures)}
      description={
        figures.contacts && parts.length ? (
          <LinkSentence as="span" size="body" className="growth-tallies" parts={sentence} />
        ) : (
          "A contact is mailed on a topic only while subscribed to it, and never while on Do not mail."
        )
      }
      actions={
        none ? undefined : <>
          <ImportList {...bring} />
          {saveAsSegment ? (
            <NextLink className={buttonClass({ variant: "secondary" })} href={saveAsSegment}>
              <Icon name="list-filter" /> Save as a segment
            </NextLink>
          ) : null}
          {canManage(user) ? (
            <a className={buttonClass({ variant: "secondary" })} href={hrefWith("/api/contacts/export", own)} download>
              <Icon name="download" /> Export
            </a>
          ) : null}
          <AddContact action={addContactAction} topics={topics.map((t) => ({ id: t.id, name: t.name }))} fennec={linked()} primary />
        </>
      }
    />
  );

  if ("error" in page) {
    return (
      <>
        {header}
        <div className="growth-body">
          <Alert tone="warning" title="That page of the list has gone" action={<NextLink href={hrefWith("/contacts", own)}>Start from the first page</NextLink>}>
            {page.error}
          </Alert>
        </div>
      </>
    );
  }

  if (page.rows.length === 0 && !filtered && !page.prev) {
    const fennec = await fennecSource(db);
    const said = fennec ? SOURCE_WORDS[fennec.state] : null;
    const offer = fennec?.state === "offer";
    const manage = canManage(user);
    return (
      <>
        {header}
        <div className="growth-body">
          {fennec?.state === "reading" ? <AutoRefresh everyMs={10_000} /> : null}
          {fennec?.state === "reading" && fennec.error ? (
            <Alert tone="warning" title="The last read of Fennec did not finish" live="off" action={manage ? <NextLink href="/settings/connections#fennec">See the link</NextLink> : undefined}>
              {fennec.error} {HEAD.name} tries again every few minutes.
            </Alert>
          ) : null}
          <EmptyState
            headingLevel={2}
            title={said?.title ?? "No contacts yet"}
            hint={
              said ? (
                offer && !manage ? `${said.hint} ${SOURCE_WORDS.offer.ask}` : said.hint
              ) : (
                "Import a CSV or Mailchimp export, or add someone by hand."
              )
            }
            action={
              <div className="growth-actions">
                {offer && manage ? (
                  <NextLink className={buttonClass({ variant: "primary" })} href="/settings/connections#fennec">
                    {SOURCE_WORDS.offer.link}
                  </NextLink>
                ) : null}
                <ImportList {...bring} label="Import your list" primary={!(fennec?.state === "reading" || (offer && manage))} />
                <AddContact action={addContactAction} topics={topics.map((t) => ({ id: t.id, name: t.name }))} fennec={linked()} />
              </div>
            }
          />
        </div>
      </>
    );
  }

  const at = Math.max(0, Number(textParam(params.at) ?? 0) || 0);
  const shown = page.rows.length;
  const footer =
    page.next || page.prev ? (
      <Pagination
        from={shown ? at + 1 : 0}
        to={at + shown}
        total={page.total ?? undefined}
        prevHref={page.prev ? hrefWith("/contacts", { ...own, before: page.prev, at: Math.max(0, at - LIST_PAGE) || undefined }) : null}
        nextHref={page.next ? hrefWith("/contacts", { ...own, after: page.next, at: at + shown }) : null}
      />
    ) : undefined;
  const values = Object.fromEntries(Object.entries(own).filter(([k, v]) => k !== "q" && k !== "sort" && k !== "since" && v)) as Record<string, string>;

  return (
    <>
      {header}
      <div className="growth-body">
        <ContactChanges changes={changes} />
        <ContactsTable
          ids={page.rows.map((r) => r.id)}
          topics={topics.map((t) => ({ id: t.id, name: t.name }))}
          archived={filter.archived === true}
          tag={filter.segment ? tagPickedAction.bind(null, filter.segment) : tagContactsAction}
          subscription={filter.segment ? subscribePickedAction.bind(null, filter.segment) : subscriptionAction}
          archive={archiveContactsAction}
          matching={{ total: page.total ?? 0, params: Object.fromEntries(Object.entries(paramsOfFilter(filter, "newest")).filter((e): e is [string, string] => typeof e[1] === "string")), change: changeMatchingAction }}
          footer={footer}
          toolbar={
            <ToolbarBand label="Find contacts">
              <ContactFilters q={filter.q ?? ""} values={values} facets={facets} sort={sort} matching={filtered ? count(page.total ?? 0, "contact", "contacts") : null} />
            </ToolbarBand>
          }
        >
          <ContactRows rows={page.rows} topics={topics} empty={{ title: "No contact matches", hint: "Change the search or the filters to see more." }} scoring={scoring ? { thresholds: scoring.model.thresholds } : null} />
        </ContactsTable>
      </div>
    </>
  );
}

function cameTo(r: { state: string; added: number; updated: number; unchanged: number; suppressed: number; skipped: number }): string {
  const parts = [
    r.added ? `${figure(r.added)} added` : "",
    r.updated ? `${figure(r.updated)} updated` : "",
    r.unchanged ? `${figure(r.unchanged)} unchanged` : "",
    r.suppressed ? `${figure(r.suppressed)} on do not mail` : "",
    r.skipped ? `${figure(r.skipped)} skipped` : "",
  ].filter(Boolean);
  if (parts.length) return parts.join(", ");
  return r.state === "done" ? "Nothing new" : r.state === "failed" ? "Nothing imported" : "Nothing yet";
}
