import type { Metadata } from "next";
import NextLink from "next/link";
import { Chip } from "@/packages/brand/react/controls";
import { Accordion } from "@/packages/brand/react/Navigation";
import { EmptyState } from "@/packages/brand/react/feedback";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { IdentCell, Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { listTopics } from "@/lib/audience/topics";
import { AUDIENCE_RULES, count, figure, RULE_COPY } from "@/lib/audience/words";
import { Meter } from "@/packages/brand/react/Notice";
import "@/components/audience/audience.css";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { addTopicAction, archiveTopicAction, editTopicAction, restoreTopicAction } from "./actions";
import { AddTopic, ArchivedTopicActions, TopicRowActions } from "./TopicForm";
import { PageHead } from "@/components/shell/PageHead";
import { peopleCounts, peopleFigures } from "@/lib/audience/head";

export const metadata: Metadata = { title: "Topics" };
export const dynamic = "force-dynamic";

/** Choosing who a topic reaches, and archiving one, are for a person who can manage Growth. */
export default async function TopicsPage() {
  const user = await requirePageUser();
  const [all, figures] = await Promise.all([listTopics(getDb(), { archived: true }), peopleFigures(getDb())]);
  const topics = all.filter((t) => !t.archivedAt);
  const archived = all.filter((t) => t.archivedAt);
  const manager = canManage(user);
  const rules = AUDIENCE_RULES.map((r) => ({ value: r, label: RULE_COPY[r].label, sentence: RULE_COPY[r].sentence }));
  return (
    <>
      <PageHead
        counts={peopleCounts(figures)}
        title="Topics"
        description="Each mail goes out on one topic."
        actions={<AddTopic rules={rules} canChooseRule={manager} action={addTopicAction} />}
      />
      <div className="growth-body">
        {topics.length === 0 ? (
          <EmptyState headingLevel={2} title="No topics" hint="Add one, such as your newsletter, so contacts have something to subscribe to." />
        ) : (
          <ul className="growth-rows" aria-label="Topics">
            {topics.map((t) => {
              // A topic for notices goes to everyone but those who left it (and never to anyone on Do not mail): said in
              // words, since its sign-ups are not who it reaches.
              const notices = t.rule === "not_unsubscribed";
              return (
              <li key={t.id} className="growth-row growth-topic-row">
                <div className="growth-row-main">
                  <span className="growth-row-title">
                    {t.name}
                    <Chip size="sm" tone={t.rule === "subscribed" ? "accent" : "quiet"} title={RULE_COPY[t.rule].sentence}>
                      {RULE_COPY[t.rule].label}
                    </Chip>
                  </span>
                  {t.description ? <p className="growth-row-line">{t.description}</p> : null}
                </div>
                <div className="growth-topic-share">
                  <span className="growth-topic-figures">
                    {notices ? (
                      <span>
                        <b>Everyone</b> who can be mailed
                      </span>
                    ) : (
                      <NextLink href={`/contacts?topic=${t.id}:subscribed`}>
                        <b>{figure(t.subscribed)}</b> subscribed
                      </NextLink>
                    )}
                    {t.unsubscribed ? <NextLink href={`/contacts?topic=${t.id}:unsubscribed`}>{`${figure(t.unsubscribed)} unsubscribed`}</NextLink> : null}
                  </span>
                  {notices ? null : (
                    <Meter inline value={t.subscribed} max={Math.max(1, figures.contacts)} tone="accent" label={`${t.name}: ${count(t.subscribed, "contact", "contacts")} of ${figure(figures.contacts)} subscribed`} />
                  )}
                </div>
                <TopicRowActions
                  topic={{ name: t.name, description: t.description, rule: t.rule }}
                  rules={rules}
                  canManage={manager}
                  edit={editTopicAction.bind(null, t.id)}
                  archive={archiveTopicAction.bind(null, t.id)}
                />
              </li>
              );
            })}
          </ul>
        )}
        {archived.length ? (
          <div className="growth-topics-archived">
          <Accordion
            flush
            type="multiple"
            items={[
              {
                value: "archived",
                title: archived.length === 1 ? "One archived topic" : `${archived.length} archived topics`,
                meta: manager ? "Closed to sign-ups and mail until brought back." : `Closed to sign-ups. A person who can manage ${HEAD.place} can bring one back.`,
                content: (
                  <Table caption="Archived topics" stack="line" layout="fixed" embedded>
                    <THead>
                      <Tr>
                        <Th>Archived topic</Th>
                        <Th width={180}>Still subscribed</Th>
                        <Th width={150}>Archived</Th>
                        <Th width={60} align="end">
                          <span className="fx-sr-only">Actions</span>
                        </Th>
                      </Tr>
                    </THead>
                    <TBody>
                      {archived.map((t) => (
                        <Tr key={t.id}>
                          <Td>
                            <IdentCell title={t.name} titleText={t.name} sub={t.description ?? undefined} />
                          </Td>
                          <Td label="Still subscribed">{count(t.subscribed, "contact", "contacts")}</Td>
                          <Td label="Archived">
                            <LocalTime at={t.archivedAt!} format="date" />
                          </Td>
                          <Td align="end">{manager ? <ArchivedTopicActions name={t.name} restore={restoreTopicAction.bind(null, t.id)} /> : null}</Td>
                        </Tr>
                      ))}
                    </TBody>
                  </Table>
                ),
              },
            ]}
          />
          </div>
        ) : null}
      </div>
    </>
  );
}
