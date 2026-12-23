import NextLink from "next/link";
import { enumParam, hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { Avatar } from "@/packages/brand/react/Avatar";
import { Chip } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Pagination } from "@/packages/brand/react/Navigation";
import { LIST_PAGE } from "@/lib/list-page";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import {
  IdentCell,
  Table,
  TBody,
  Td,
  Th,
  THead,
  Tr,
} from "@/packages/brand/react/Table";
import { figure } from "@/lib/audience/words";
import { getDb } from "@/lib/db/client";
import type { SignupState } from "@/lib/db/schema";
import type { GuideRow } from "@/lib/guides/guides";
import { guideResults, listGuideRequests, RESULT_DAYS } from "@/lib/guides/requests";
import {
  GUIDE_NOT_MAILABLE_WORDS,
  GUIDE_REQUEST_STATE_WORDS,
  GUIDE_VIA_WORDS,
} from "@/lib/guides/words";

const PAGE = LIST_PAGE;

const NEWSLETTER: Record<
  SignupState,
  { label: string; tone: "success" | "quiet" | "warning" }
> = {
  confirmed: { label: "Joined", tone: "success" },
  pending: { label: "Waiting for their yes", tone: "quiet" },
  expired: { label: "Never said yes", tone: "quiet" },
};

/** A request keeps no address of its own: the contact holds it. */
export async function GuideRequests({ guide, total, query }: { guide: Pick<GuideRow, "id" | "formId">; total: number; query: Record<string, string | string[] | undefined> }) {
  const db = getDb();
  const days = Number(enumParam(query.days, RESULT_DAYS.map(String)) ?? "30");
  const after = textParam(query.after) || null;
  const before = textParam(query.before) || null;
  const at = Math.max(0, Number(textParam(query.at)) || 0);
  const [figures, page] = await Promise.all([
    guideResults(db, guide.id, days),
    listGuideRequests(db, guide.id, { cursor: after, before, limit: PAGE }),
  ]);
  const base = `/guides/${guide.id}`;
  const own = { show: "requests", days: days === 30 ? undefined : String(days) };
  const shown = page.rows.length;
  // Delivered is the rule: the Email column is drawn only while a row on this page says something else.
  const mailTrouble = page.rows.some((r) => r.state !== "mailed" || r.notMailable);

  const pager =
    page.next || at > 0 ? (
      <Pagination
        from={shown ? at + 1 : 0}
        to={at + shown}
        total={page.total}
        prevHref={
          page.prev
            ? hrefWith(base, {
                ...own,
                before: page.prev,
                at: Math.max(0, at - PAGE) || undefined,
              })
            : null
        }
        nextHref={
          page.next
            ? hrefWith(base, {
                ...own,
                after: page.next,
                at: at + shown,
              })
            : null
        }
      />
    ) : undefined;

  return (
    <section className="growth-stack" aria-label="Requests">
        {total === 0 ? null : (
          <div className="growth-guide-results">
            <p className="growth-page-results-line">
              {figures.requests === 0 ? (
                <>No requests in the last {days} days.</>
              ) : (
                <>
                  {figures.requests === total ? (
                    <>All of them came in the last {days} days</>
                  ) : (
                    <>
                      <b>{figure(figures.requests)}</b> {figures.requests === 1 ? "request" : "requests"} in the last {days} days
                    </>
                  )}
                  {": "}
                  {figures.delivered === figures.requests ? "every one delivered, " : <><b>{figure(figures.delivered)}</b> delivered,{" "}</>}
                  <b>{figure(figures.downloaded)}</b> downloaded
                  {figures.downloads > figures.downloaded
                    ? ` (${figure(figures.downloads)} downloads)`
                    : ""}{" "}
                  and <b>{figure(figures.joined)}</b> joined the newsletter.
                </>
              )}
            </p>
            <SegmentedLinks
              label="Over the last"
              size="sm"
              value={String(days)}
              href={(v) => hrefWith(base, { show: "requests", days: v === "30" ? undefined : v })}
              options={RESULT_DAYS.map((d) => ({
                value: String(d),
                label: `${d} days`,
              }))}
            />
          </div>
        )}
        {total === 0 ? (
          <EmptyState
            headingLevel={2}
            title="No requests yet"
            hint="Put the guide on a page or a post, or on your website: each person who asks for it shows here, and on Contacts."
          />
        ) : (
          <Table
            caption="Requests"
            stack="line" className="growth-lined"
            layout="fixed"
            footer={pager}
          >
            <THead>
              <Tr>
                <Th>Who</Th>
                <Th width={190}>Where</Th>
                {mailTrouble ? <Th width={150}>Email</Th> : null}
                <Th width={130}>Downloads</Th>
                <Th width={150}>Newsletter</Th>
                <Th width={120} align="end">Asked</Th>
              </Tr>
            </THead>
            <TBody>
              {page.rows.map((r) => {
                const why = r.notMailable
                  ? GUIDE_NOT_MAILABLE_WORDS[r.notMailable]
                  : r.state === "failed"
                    ? r.mailProblem
                    : null;
                return (
                  <Tr key={r.id} href={`/contacts/${r.contactId}`}>
                    <Td>
                      <IdentCell
                        title={
                          <Link asChild>
                            <NextLink href={`/contacts/${r.contactId}`}>
                              {r.name ?? r.email}
                            </NextLink>
                          </Link>
                        }
                        titleText={r.name ?? r.email}
                        sub={r.name ? r.email : undefined}
                        lead={<Avatar name={r.name ?? r.email} size="sm" />}
                      />
                    </Td>
                    <Td>
                      <span className="growth-stack-tight">
                        <span>{GUIDE_VIA_WORDS[r.via.kind]}</span>
                        <span className="growth-muted growth-guide-host growth-guide-req-detail" title={r.via.host}>
                          {r.via.host}
                        </span>
                      </span>
                    </Td>
                    {mailTrouble ? <Td>
                      {r.state === "mailed" ? null : (
                        <span className="growth-stack-tight">
                          <span className="growth-chips">
                            <Chip
                              size="sm"
                              tone={GUIDE_REQUEST_STATE_WORDS[r.state].tone}
                              title={why ?? undefined}
                            >
                              {GUIDE_REQUEST_STATE_WORDS[r.state].label}
                            </Chip>
                          </span>
                          {why ? (
                            <span className="growth-muted">{why}</span>
                          ) : null}
                        </span>
                      )}
                    </Td> : null}
                    <Td>
                      {r.downloads ? (
                        <span className="growth-stack-tight">
                          <span>
                            {r.downloads === 1
                              ? "Once"
                              : `${figure(r.downloads)} times`}
                          </span>
                          {r.firstDownloadAt ? (
                            <span className="growth-muted growth-guide-req-detail">
                              First{" "}
                              <LocalTime
                                at={r.firstDownloadAt}
                                format="relative"
                              />
                            </span>
                          ) : null}
                        </span>
                      ) : (
                        <span className="growth-muted">Not yet</span>
                      )}
                    </Td>
                    <Td>
                      {r.signup ? (
                        <Chip size="sm" tone={NEWSLETTER[r.signup].tone}>
                          {NEWSLETTER[r.signup].label}
                        </Chip>
                      ) : (
                        <span className="growth-muted">
                          {guide.formId ? "Box not ticked" : "No box offered"}
                        </span>
                      )}
                    </Td>
                    <Td end align="end">
                      <LocalTime at={r.createdAt} format="relative" />
                    </Td>
                  </Tr>
                );
              })}
            </TBody>
          </Table>
        )}
    </section>
  );
}
