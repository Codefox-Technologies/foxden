import NextLink from "next/link";
import { Avatar } from "@/packages/brand/react/Avatar";
import { Chip } from "@/packages/brand/react/controls";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { PickAll, PickBox } from "@/packages/brand/react/Selection";
import { IdentCell, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import type { JourneyPerson } from "@/lib/journeys/people";
import "./journeys.css";

const TONE = { active: "accent", held: "warning", done: "success", left: "quiet" } as const;

/** In the journey's zone, when every row shares one day (and there is more than one row); else null. */
export function sameEnteredDay(rows: readonly JourneyPerson[], tz?: string): Date | null {
  if (rows.length < 2) return null;
  const day = (at: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: tz ?? "UTC" }).format(at);
  const first = day(rows[0]!.enteredAt);
  return rows.every((r) => day(r.enteredAt) === first) ? rows[0]!.enteredAt : null;
}

/** `where={false}` and `entered={false}` leave out a column whose value is the same on every row. */
export function PeopleRows({ rows, pick, empty, tz, now = Date.now(), where: showWhere = true, entered: showEntered = true, next: showNext = true }: { rows: JourneyPerson[]; pick: boolean; empty: { title: string; hint?: string; filtered?: boolean }; /** The journey's own zone, in which its times read. */ tz?: string; now?: number; where?: boolean; entered?: boolean; /** Leave out Next move when no row can have one (finished or left). */ next?: boolean }) {
  const columns = 2 + (showWhere ? 1 : 0) + (showEntered ? 1 : 0) + (showNext ? 1 : 0);
  return (
    <>
      <THead>
        <Tr>
          <Th>{pick ? <span className="growth-pick-head"><PickAll aria-label="Pick everyone on this page" /> Contact</span> : "Contact"}</Th>
          {showWhere ? <Th width={230}>Where</Th> : null}
          <Th width={130} data-roomy="">Since</Th>
          {showNext ? <Th width={210}>Next move</Th> : null}
          {showEntered ? <Th width={120} data-roomy="">Entered</Th> : null}
        </Tr>
      </THead>
      <TBody>
        {rows.length === 0 ? (
          <TableEmpty columns={columns} filtered={empty.filtered} title={empty.title} hint={empty.hint} />
        ) : (
          rows.map((p) => {
            const name = p.name ?? p.email ?? "An erased contact";
            const where = p.state === "active" ? (p.stepWords ?? "Moving on") : (p.exitWords ?? "Left");
            return (
              <Tr key={p.id} href={p.email ? `/contacts/${p.contactId}` : undefined}>
                <Td>
                  <IdentCell
                    lead={<Avatar name={name} person={p.contactId} size="md" />}
                    pick={pick ? <PickBox id={p.contactId} aria-label={`Pick ${name}`} /> : undefined}
                    title={
                      p.email ? (
                        <Link asChild>
                          <NextLink href={`/contacts/${p.contactId}`}>{name}</NextLink>
                        </Link>
                      ) : (
                        name
                      )
                    }
                    titleText={name}
                    sub={p.name && p.email ? p.email : p.round > 1 ? `Pass ${p.round}` : undefined}
                  />
                </Td>
                {showWhere ? (
                <Td label="Where" end>
                  <span className={p.state === "left" ? "growth-chips growth-jn-where" : "growth-stack-tight growth-jn-where"} title={where}>
                    {p.state === "active" ? (
                      <span>{where}</span>
                    ) : (
                      <span>
                        <Chip size="sm" tone={TONE[p.state]}>
                          {p.stateWords}
                        </Chip>
                      </span>
                    )}
                    {p.state === "left" ? <span className="growth-muted growth-jn-why-left">{where}</span> : null}
                    {p.attempts >= 6 && p.lastError ? <span className="growth-muted">Could not be moved on: {p.lastError}</span> : null}
                  </span>
                </Td>
                ) : null}
                <Td label="Since" data-wide="" data-roomy="">
                  {p.state === "held" ? (
                    <LocalTime at={p.enteredAt} format="relative" tz={tz} />
                  ) : p.endedAt ? (
                    <LocalTime at={p.endedAt} format="relative" tz={tz} />
                  ) : p.since ? (
                    <LocalTime at={p.since} format="relative" tz={tz} />
                  ) : (
                    <span className="growth-muted">Not yet</span>
                  )}
                </Td>
                {showNext ? (
                <Td label="Next move">
                  {p.state === "active" && p.nextMoveAt ? (
                    // A move that should have happened says so, rather than reading as one to come.
                    new Date(p.nextMoveAt).getTime() < now - 60 * 60_000 ? (
                      <span className="growth-jn-late">
                        Late, due <LocalTime at={p.nextMoveAt} format="relative" tz={tz} />
                      </span>
                    ) : (
                      <LocalTime at={p.nextMoveAt} format="datetime" tz={tz} zone={false} />
                    )
                  ) : p.state === "held" ? (
                    <span className="growth-muted">When a person lets them in</span>
                  ) : null }
                </Td>
                ) : null}
                {showEntered ? (
                  <Td label="Entered" data-wide="" data-roomy="">
                    <LocalTime at={p.enteredAt} format="date" tz={tz} />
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
