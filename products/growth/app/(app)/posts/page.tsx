import type { Metadata } from "next";
import { HEAD } from "@/lib/brand/head";
import NextLink from "next/link";
import { hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { buttonClass } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Icon } from "@/packages/brand/react/icons";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { TimesIn } from "@/components/shell/TimesIn";
import { Pagination } from "@/packages/brand/react/Navigation";
import { LIST_PAGE } from "@/lib/list-page";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { Link } from "@/packages/brand/react/Link";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { WaitingForYou } from "@/components/outward/WaitingForYou";
import { lineBeyondName } from "@/components/social/line-beyond-name";
import { waitingLooks } from "@/lib/home/brief";
import { ItemThumb } from "@/components/calendar/ItemThumb";
import { postMark } from "@/components/calendar/entry";
import { NetworkMark, NetworkMarks } from "@/components/moments/NetworkMarks";
import { StateMark } from "@/components/moments/StateMark";
import { imagePath } from "@/lib/design/images";
import { requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import type { PostState } from "@/lib/db/schema/social";
import { waitingForPeople } from "@/lib/outward/registry";
import { listAccounts } from "@/lib/social/accounts";
import { leadFigure } from "@/lib/social/figure-words";
import { listPosts, type PostView } from "@/lib/social/posts";
import { POST_STATE_COPY } from "@/lib/social/words";
import { stateFilterOptions } from "@/lib/outward/words";
import { ListFilters } from "../campaigns/ListFilters";
import { PageHead } from "@/components/shell/PageHead";

export const metadata: Metadata = { title: "Posts" };

const MARKS_SHOWN = 4;

export const dynamic = "force-dynamic";

const STATES = Object.keys(POST_STATE_COPY) as PostState[];

function whenOf(p: PostView) {
  const went = p.targets.map((t) => t.publishedAt).filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime())[0];
  if (went) return { label: "Published", at: went };
  // Sent, and nothing known to have arrived (refused everywhere, or not known): when it was first sent.
  const sent = p.targets.map((t) => t.firstAttemptAt).filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime())[0];
  if (sent && p.state !== "scheduled" && p.state !== "draft") return { label: "Sent", at: sent };
  if (p.state === "waiting" && (p.askedFor ?? p.publishAt)) return { label: "Asks for", at: (p.askedFor ?? p.publishAt)! };
  if (p.publishAt) return { label: p.state === "scheduled" ? "Goes" : "Planned", at: p.publishAt };
  if (p.state === "publishing" && p.releasedAt) return { label: "Released", at: p.releasedAt };
  return null;
}

export default async function PostsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const query = await searchParams;
  const states = (textParam(query.state) ?? "").split(",").filter((s): s is PostState => (STATES as string[]).includes(s));
  const account = textParam(query.account);
  const whose = textParam(query.whose) === "company" ? "company" : textParam(query.whose) === "mine" ? "mine" : "everyone";
  const cursor = textParam(query.cursor) ?? null;
  const at = cursor ? Math.max(0, Number(textParam(query.at) ?? 0) || 0) : 0;
  const db = getDb();
  const [page, waiting, accounts] = await Promise.all([listPosts(db, user, { states, accountId: account, whose, after: cursor, limit: LIST_PAGE }), cursor ? Promise.resolve([]) : waitingForPeople(db, user, "post"), listAccounts(db, user)]);
  const looks = await waitingLooks(db, waiting);
  const filtered = states.length > 0 || !!account || whose !== "everyone";
  const empty = page.rows.length === 0 && !filtered && !cursor;
  const newPostLeads = !empty;

  const filters = (
    <ListFilters
      facets={[
        { name: "state", label: "State", multiple: true, options: stateFilterOptions(STATES, POST_STATE_COPY) },
        { name: "account", label: "Account", options: accounts.map((a) => ({ value: a.id, label: `${a.networkLabel}, ${a.handle}` })) },
        { name: "whose", label: "Posted as", options: [{ value: "company", label: "The company" }, { value: "mine", label: "You" }] },
      ]}
      values={{ state: states.join(","), account: account ?? "", whose: whose === "everyone" ? "" : whose }}
      matching={filtered ? `${at + page.rows.length} ${at + page.rows.length === 1 ? "post" : "posts"}${page.next ? " and more" : ""}` : undefined}
    />
  );

  // A list with no wrapper, so a phone folds the secondaries behind More.
  const actions = (
    <>
      <NextLink className={buttonClass({ variant: "secondary" })} href="/social/accounts">
        Social accounts
      </NextLink>
      <NextLink className={buttonClass({ variant: newPostLeads ? "primary" : "secondary" })} href="/posts/new">
        <Icon name="plus" /> New post
      </NextLink>
    </>
  );

  return (
    <>
      <PageHead title="Posts" description={accounts.length ? `Every post on your ${accounts.length === 1 ? "social account" : `${accounts.length} social accounts`}, newest change first, with what it is waiting for and what it did.` : "Every post you write, newest change first, with what it is waiting for and what it did."} actions={actions} />
      <div className="growth-body">
        <WaitingForYou items={waiting} looks={looks} />
        {accounts.length === 0 && page.rows.length === 0 && !filtered ? (
          <EmptyState
            moment="welcome"
            headingLevel={2}
            title="Connect an account first"
            hint={`Connect Bluesky or Mastodon first. LinkedIn and Facebook need a person who can manage ${HEAD.place}.`}
            action={
              <NextLink className={buttonClass({ variant: "primary" })} href="/social/accounts">
                Social accounts
              </NextLink>
            }
          />
        ) : empty ? (
          <EmptyState
            moment="empty"
            headingLevel={2}
            title="Nothing written yet"
            hint="Write once, adapted for each network."
            action={
              <NextLink className={buttonClass({ variant: "primary" })} href="/posts/new">
                <Icon name="plus" /> New post
              </NextLink>
            }
          />
        ) : (
          <Table
            caption="Posts"
            className="growth-posts-table"
            stack="line"
            layout="fixed"
            toolbar={
              <ToolbarBand label="Which posts" className="growth-view-band">
                {filters}
              </ToolbarBand>
            }
          >
            <THead>
              <Tr>
                <Th>Post</Th>
                <Th width={128}>Accounts</Th>
                <Th width={216}>
                  When
                  <TimesIn inline />
                </Th>
                <Th width={136}>State</Th>
              </Tr>
            </THead>
            <TBody>
              {page.rows.length === 0 ? (
                <TableEmpty columns={4} filtered title="No posts match" hint="Choose another state, or see them all." action={<NextLink className={buttonClass({ variant: "secondary" })} href="/posts">Clear the filter</NextLink>} />
              ) : (
                page.rows.map((p) => {
                  const when = whenOf(p);
                  const published = p.targets.filter((t) => t.state === "published").length;
                  const differ = p.targets.length > 0 && new Set(p.targets.map((t) => t.state)).size > 1;
                  const networks = [...new Set(p.accounts.map((a) => a.network))];
                  const marks = p.accounts.length ? (
                    <>
                      <NetworkMarks channels={networks.slice(0, MARKS_SHOWN)} size="md" label={p.accounts.map((a) => `${a.networkLabel}, ${a.handle}`).join("; ")} otherName={p.accounts.find((a) => a.network === "other")?.networkLabel} />
                      {networks.length > MARKS_SHOWN ? <span className="growth-muted" aria-hidden="true">+{networks.length - MARKS_SHOWN}</span> : null}
                    </>
                  ) : null;
                  const did = p.targets.flatMap((t) => {
                    const figure = leadFigure(t);
                    return figure ? [{ network: t.network, figure }] : [];
                  });
                  return (
                    <Tr key={p.id} href={`/posts/${p.id}`}>
                      <Td>
                        <IdentCell
                          lead={p.media[0]?.name ? <ItemThumb kind="post" picture={imagePath(p.media[0].name)} icon="text" className="growth-posts-thumb" /> : undefined}
                          title={
                            <Link asChild>
                              <NextLink href={`/posts/${p.id}`}>{p.name}</NextLink>
                            </Link>
                          }
                          titleText={p.name}
                          sub={p.text ? lineBeyondName(p.text, p.name).slice(0, 120) || undefined : "No words yet"}
                          flags={marks ? <span className="growth-posts-flags">{marks}</span> : undefined}
                        />
                      </Td>
                      <Td>
                        <span className="growth-actions">
                          {marks ?? <span className="growth-muted">No account yet</span>}
                          {differ ? <span className="growth-muted">{published} of {p.targets.length} published</span> : null}
                        </span>
                      </Td>
                      <Td>
                        {when || did.length ? (
                          <span className="growth-post-when">
                            {when ? (
                              <span>
                                <span className="growth-muted">{when.label}</span> <LocalTime at={when.at} format="datetime" zone={false} />
                              </span>
                            ) : null}
                            {did.length ? (
                              <span className="growth-post-did">
                                {did.map((d) => (
                                  <span key={d.network}>
                                    <NetworkMark channel={d.network} size="sm" /> {d.figure}
                                  </span>
                                ))}
                              </span>
                            ) : null}
                          </span>
                        ) : (
                          <span className="growth-muted">Not planned</span>
                        )}
                      </Td>
                      <Td>
                        {/* A post overdue to be posted by hand wears the overdue mark, whatever its lines' state. */}
                        <span className="growth-stack-tight">
                          <StateMark state={postMark(p)} label={p.words} />
                        </span>
                      </Td>
                    </Tr>
                  );
                })
              )}
            </TBody>
          </Table>
        )}
        {page.next || cursor ? (
          <Pagination
            from={page.rows.length ? at + 1 : 0}
            to={at + page.rows.length}
            total={page.total}
            prevHref={cursor ? hrefWith("/posts", { state: states.join(",") || undefined, account, whose: whose === "everyone" ? undefined : whose }) : null}
            nextHref={page.next ? hrefWith("/posts", { state: states.join(",") || undefined, account, whose: whose === "everyone" ? undefined : whose, cursor: page.next, at: at + page.rows.length }) : null}
          />
        ) : null}
      </div>
    </>
  );
}
