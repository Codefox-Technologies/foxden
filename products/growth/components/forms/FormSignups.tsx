import NextLink from "next/link";
import { enumParam, hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { Avatar } from "@/packages/brand/react/Avatar";
import { Chip } from "@/packages/brand/react/controls";
import { SectionHead } from "@/packages/brand/react/Frame";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Pagination } from "@/packages/brand/react/Navigation";
import { LIST_PAGE } from "@/lib/list-page";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { Count, ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { count } from "@/lib/audience/words";
import { getDb } from "@/lib/db/client";
import type { SignupState } from "@/lib/db/schema";
import { listSignups, topicNamesOf, type FormRow, type FormStats } from "@/lib/forms/forms";
import { MAIL_PROBLEM_COPY, SIGNUP_BLOCK_COPY, SIGNUP_STATE_COPY, SIGNUP_STATES } from "@/lib/forms/words";
import "./forms.css";

const PAGE = LIST_PAGE;

/** What each sign-up keeps as proof is on the contact's own page. */
export async function FormSignups({ form, stats, query }: { form: FormRow; stats: FormStats; query: Record<string, string | string[] | undefined> }) {
  const db = getDb();
  const state = enumParam(query.state, SIGNUP_STATES) as SignupState | undefined;
  const after = textParam(query.after) || null;
  const before = textParam(query.before) || null;
  const at = Math.max(0, Number(textParam(query.at)) || 0);
  const page = await listSignups(db, form.id, { state, cursor: after, before, limit: PAGE });
  const names = await topicNamesOf(db, page.rows.flatMap((r) => r.topicIds));
  const base = `/forms/${form.id}`;
  const own = { state };
  const shown = page.rows.length;
  // A form that signs people up to one topic says it once in its head, never on every row.
  const topicsColumn = form.topicIds.length > 1;

  const showLinks = (
    <SegmentedLinks
      label="Show"
      size="sm"
      value={state ?? "all"}
      href={(v) => (v === "all" ? `${base}#signups` : `${hrefWith(base, { state: v })}#signups`)}
      options={[{ value: "all", label: "All" }, ...SIGNUP_STATES.map((s) => ({ value: s, label: SIGNUP_STATE_COPY[s].short }))]}
    />
  );
  const pager =
    page.next || at > 0 ? (
      <Pagination from={shown ? at + 1 : 0} to={at + shown} total={page.total} prevHref={page.prev ? hrefWith(base, { ...own, before: page.prev, at: Math.max(0, at - PAGE) || undefined }) : null} nextHref={page.next ? hrefWith(base, { ...own, after: page.next, at: at + shown }) : null} />
    ) : undefined;

  return (
    <section className="growth-stack" id="signups" aria-labelledby="growth-form-signups">
      <SectionHead id="growth-form-signups" title="Sign-ups" />
        {stats.signups === 0 ? (
          <EmptyState bare headingLevel={3} title="No sign-ups yet" hint="Each person who signs up shows here." />
        ) : (
          <Table
            caption="Sign-ups"
            stack="line" className="growth-lined"
            layout="fixed"
            toolbar={
              <ToolbarBand label="Which sign-ups">
                {showLinks}
                <span className="fx-toolbar-grow" />
                <Count>{count(page.total, "sign-up", "sign-ups")}</Count>
              </ToolbarBand>
            }
            footer={pager}
          >
            <THead>
              <Tr>
                <Th>Who</Th>
                <Th width={200}>State</Th>
                {topicsColumn ? <Th width={240}>Topics</Th> : null}
                <Th width={150} align="end">Signed up</Th>
              </Tr>
            </THead>
            <TBody>
              {page.rows.length === 0 ? (
                <TableEmpty columns={topicsColumn ? 4 : 3} title="None in this state" hint="Choose All to see every sign-up." />
              ) : (
                page.rows.map((r) => {
                  const why = r.notMailable ? SIGNUP_BLOCK_COPY[r.notMailable] : r.mailProblem ? (MAIL_PROBLEM_COPY[r.mailProblem] ?? null) : null;
                  return (
                    <Tr key={r.id} href={`/contacts/${r.contactId}`}>
                      <Td>
                        <IdentCell
                          lead={<Avatar name={r.name || r.email} size="sm" />}
                          title={
                            <Link asChild>
                              <NextLink href={`/contacts/${r.contactId}`}>{r.name || r.email}</NextLink>
                            </Link>
                          }
                          titleText={r.name || r.email}
                          sub={r.name ? r.email : undefined}
                        />
                      </Td>
                      <Td>
                        <span className="growth-stack-tight">
                          <span className="growth-chips">
                            <Chip size="sm" tone={SIGNUP_STATE_COPY[r.state].tone}>
                              {SIGNUP_STATE_COPY[r.state].label}
                            </Chip>
                            {r.confirmation === "off" ? (
                              <Chip size="sm" tone="quiet">
                                No confirmation
                              </Chip>
                            ) : r.confirmation === "email_link" ? (
                              <Chip size="sm" tone="quiet">
                                From your email&apos;s link
                              </Chip>
                            ) : null}
                          </span>
                          {why ? <span className="growth-muted">{why}</span> : null}
                        </span>
                      </Td>
                      {topicsColumn ? <Td>{r.topicIds.map((t) => names.get(t) ?? "a topic no longer here").join(", ")}</Td> : null}
                      <Td label="Signed up" end align="end">
                        <LocalTime at={r.createdAt} format="relative" />
                      </Td>
                    </Tr>
                  );
                })
              )}
            </TBody>
          </Table>
        )}
    </section>
  );
}
