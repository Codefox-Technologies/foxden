import type { SpaceType } from "./types";

/**
 * What saving a space type changed, in the words its admin reads back (Settings, Space types): the type's name, then
 * each change that reaches its spaces said plainly ("Clients saved. AI edits now save at once in every Clients
 * space."), and the rest named in one line. Pure, so the action and its test say it the same way.
 */

const AGENTS: Record<SpaceType["agents"], (plural: string) => string> = {
  write: (p) => `AI edits now save at once in every ${p} space.`,
  suggest: (p) => `An AI's edit in ${p} now waits as a suggestion someone accepts.`,
  read: (p) => `AI now only reads ${p}.`,
};

const LINK_MENTIONS: Record<SpaceType["linkMentions"], (plural: string) => string> = {
  on: (p) => `An AI's save in ${p} now links the known pages it names.`,
  suggest: (p) => `An AI's save in ${p} now lists the known pages it names without a link, and links none.`,
  off: (p) => `An AI's save in ${p} now says only what it links.`,
};

/** The other settings, as the editor names them, in its order. */
const OTHERS: Array<[keyof SpaceType, string]> = [
  ["position", "its place in the sidebar"],
  ["railCap", "how many show in the sidebar"],
  ["goLetters", "shortcut letters"],
  ["look", "its look"],
  ["icon", "its look"],
  ["emoji", "its look"],
  ["link", "what its spaces are linked to"],
  ["forOneParty", "whether each is for one party"],
  ["holdsRooms", "rooms"],
  ["outsideSharing", "outside sharing"],
  ["defaultVisibility", "who can open a new one"],
  ["graphSlot", "its colour in the graph"],
  ["columns", "its page's columns"],
];

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function typeSavedNotice(before: SpaceType, after: SpaceType, startingTitle: string | null, instructionsTitle: string | null = null): string {
  const said: string[] = [];
  if (before.plural !== after.plural || before.singular !== after.singular) said.push(`It is called ${after.plural} everywhere now.`);
  if (before.agents !== after.agents) said.push(AGENTS[after.agents](after.plural));
  if (before.startingTemplateId !== after.startingTemplateId) said.push(after.startingTemplateId ? `A new one starts with ${startingTitle ?? "the template you chose"}.` : "A new one starts empty.");
  if (before.instructionsTemplateId !== after.instructionsTemplateId) {
    said.push(after.instructionsTemplateId ? `Agents read ${instructionsTitle ?? "the template you chose"} before writing in one, unless it has its own.` : "Agents read only a space's own instructions in one.");
  }
  if (before.linkMentions !== after.linkMentions) said.push(LINK_MENTIONS[after.linkMentions](after.plural));
  if (before.staleAfterDays !== after.staleAfterDays) said.push(`A page in one is stale after ${after.staleAfterDays} ${after.staleAfterDays === 1 ? "day" : "days"}.`);
  const others = [...new Set(OTHERS.filter(([k]) => !same(before[k], after[k])).map(([, words]) => words))];
  if (others.length) said.push(`Changed: ${others.length > 1 ? `${others.slice(0, -1).join(", ")} and ${others.at(-1)}` : others[0]}.`);
  return said.length ? `${after.plural} saved. ${said.join(" ")}` : `${after.plural} saved: nothing had changed.`;
}
