import NextLink from "next/link";
import { Avatar } from "@/packages/brand/react/Avatar";
import { Chip } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { Link } from "@/packages/brand/react/Link";
import { SuiteHead } from "@/packages/brand/react/SuiteHead";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Tag } from "@/packages/brand/react/Marks";
import { PickAll, PickBox } from "@/packages/brand/react/Selection";
import { IdentCell, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { contactName, type ListedContact } from "@/lib/audience/contacts";
import { faceName, REASON_COPY } from "@/lib/audience/words";
import { THRESHOLD_TONE } from "@/lib/scoring/words";
import "@/components/audience/audience.css";

export function ContactRows({
  rows,
  topics,
  empty,
  scoring,
}: {
  rows: ListedContact[];
  topics: ReadonlyArray<{ id: string; name: string }>;
  empty: { title: string; hint: string };
  /** Once score rules are published: the live thresholds its chips name. */
  scoring?: { thresholds: ReadonlyArray<{ id: string; name: string; tone: "warm" | "hot" }> } | null;
}) {
  const topicName = new Map(topics.map((t) => [t.id, t.name]));
  return (
    <>
      <THead>
        <Tr>
          <Th>
            <span className="growth-pick-head">
              <PickAll aria-label="Pick every contact on this page" /> Contact
            </span>
          </Th>
          <Th width="18%">Topics</Th>
          <Th width="15%">Tags</Th>
          <Th width={104}>Added</Th>
          {scoring ? (
            <Th width={136} numeric>
              Score
            </Th>
          ) : null}
        </Tr>
      </THead>
      <TBody>
        {rows.length === 0 ? (
          <TableEmpty columns={scoring ? 5 : 4} filtered title={empty.title} hint={empty.hint} />
        ) : (
          rows.map((c) => {
            const name = contactName(c);
            // An address alone is split (the part before the @, then its company or domain), so a cut name never hides where
            // they are from.
            const bare = name === c.email;
            const at = c.email.lastIndexOf("@");
            const title = bare && at > 0 ? c.email.slice(0, at) : name;
            const band = scoring?.thresholds.find((t) => t.id === c.scoreBand);
            return (
              <Tr key={c.id} href={`/contacts/${c.id}`}>
                <Td>
                  <IdentCell
                    lead={<Avatar name={faceName(name)} person={c.id} size="md" />}
                    pick={<PickBox id={c.id} aria-label={`Pick ${name}`} />}
                    title={
                      <Link asChild>
                        <NextLink href={`/contacts/${c.id}`}>{title}</NextLink>
                      </Link>
                    }
                    titleText={bare ? c.email : title}
                    sub={bare ? (c.company ?? (at > 0 ? c.email.slice(at + 1) : undefined)) : c.email}
                    mark={
                      c.origin === "fennec" || c.archivedAt || c.suppression ? (
                        <span className="growth-chips">
                          {c.origin === "fennec" ? <SuiteHead app="fennec" size={16} alt="Managed in Customers" title="Managed in Customers" /> : null}
                          {c.suppression ? (
                            <Chip size="sm" tone="danger" icon={<Icon name="ban" size={12} />} title="On the do-not-mail list">
                              {REASON_COPY[c.suppression]}
                            </Chip>
                          ) : null}
                          {c.archivedAt ? <Chip size="sm" tone="quiet">Archived</Chip> : null}
                        </span>
                      ) : undefined
                    }
                  />
                </Td>
                <Td label="Topics">
                  {c.topics.length ? (
                    <span className="growth-chips growth-one-line" title={c.topics.map((id) => topicName.get(id) ?? "A topic").join(", ")}>
                      <Chip size="sm" tone="accent">
                        {topicName.get(c.topics[0]) ?? "A topic"}
                      </Chip>
                      {c.topics.length > 1 ? <span className="growth-muted">{`+${c.topics.length - 1}`}</span> : null}
                    </span>
                  ) : null}
                </Td>
                <Td label="Tags">
                  {c.tags.length ? (
                    <span className="growth-chips growth-one-line" title={c.tags.join(", ")}>
                      {c.tags.slice(0, 1).map((t) => (
                        <Tag key={t} size="sm">
                          {t}
                        </Tag>
                      ))}
                      {c.tags.length > 1 ? <span className="growth-muted">{`+${c.tags.length - 1}`}</span> : null}
                    </span>
                  ) : null}
                </Td>
                <Td label="Added" className="growth-nowrap">
                  <LocalTime at={c.createdAt} format="date" />
                </Td>
                {scoring ? (
                  <Td label="Score" numeric>
                    {c.score === null ? (
                      <span className="growth-muted">0</span>
                    ) : (
                      <span className="growth-score-cell">
                        {band ? (
                          <Chip size="sm" tone={THRESHOLD_TONE[band.tone]}>
                            {band.name}
                          </Chip>
                        ) : null}
                        <b>{c.score}</b>
                      </span>
                    )}
                  </Td>
                ) : null}
              </Tr>
            );
          })
        )}
      </TBody>
    </>
  );
}
