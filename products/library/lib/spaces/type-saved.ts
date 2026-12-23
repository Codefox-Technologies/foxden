import type { SpaceType } from "./types";

const AGENTS: Record<SpaceType["agents"], (plural: string) => string> = {
  write: (p) => `AI edits now save at once in every ${p} space.`,
  suggest: (p) => `An AI's edit in ${p} now waits as a suggestion someone accepts.`,
  read: (p) => `AI now only reads ${p}.`,
};

/** The other settings, as the form names them, in its order. */
const OTHERS: Array<[keyof SpaceType, string]> = [
  ["look", "its look"],
  ["icon", "its look"],
  ["emoji", "its look"],
  ["link", "what its spaces are linked to"],
  ["forOneParty", "whether each is for one party"],
  ["holdsRooms", "rooms"],
  ["outsideSharing", "outside sharing"],
  ["defaultVisibility", "who can open a new one"],
];

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function typeSavedNotice(before: SpaceType, after: SpaceType, startingTitle: string | null): string {
  const said: string[] = [];
  if (before.plural !== after.plural || before.singular !== after.singular) said.push(`It is called ${after.plural} everywhere now.`);
  if (before.agents !== after.agents) said.push(AGENTS[after.agents](after.plural));
  if (before.startingTemplateId !== after.startingTemplateId) said.push(after.startingTemplateId ? `A new one starts with ${startingTitle ?? "the template you chose"}.` : "A new one starts empty.");
  const others = [...new Set(OTHERS.filter(([k]) => !same(before[k], after[k])).map(([, words]) => words))];
  if (others.length) said.push(`Changed: ${others.length > 1 ? `${others.slice(0, -1).join(", ")} and ${others.at(-1)}` : others[0]}.`);
  return said.length ? `${after.plural} saved. ${said.join(" ")}` : `${after.plural} saved: nothing had changed.`;
}
