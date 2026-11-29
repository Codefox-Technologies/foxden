/**
 * How many people are here, said the same way everywhere (Home's figure, the People badge, the People table): the
 * active people, agents counted apart, and the suspended said apart again. A suspended row is never added to
 * the people figure, and an agent is never added to it either.
 */
export interface Headcount {
  people: number;
  agents: number;
  suspended: number;
}

export function headcount(rows: readonly { kind: "person" | "agent"; status: "active" | "suspended" }[]): Headcount {
  let people = 0;
  let agents = 0;
  let suspended = 0;
  for (const row of rows) {
    if (row.status !== "active") suspended += 1;
    else if (row.kind === "agent") agents += 1;
    else people += 1;
  }
  return { people, agents, suspended };
}

/** "5 people, 1 agent, 1 suspended": each part only when there are some, and "0 people" when there is nobody. */
export function headcountLine(count: Headcount): string {
  const parts: string[] = [];
  if (count.people || (!count.agents && !count.suspended)) parts.push(`${count.people} ${count.people === 1 ? "person" : "people"}`);
  if (count.agents) parts.push(`${count.agents} ${count.agents === 1 ? "agent" : "agents"}`);
  if (count.suspended) parts.push(`${count.suspended} suspended`);
  return parts.join(", ");
}
