import { HEAD } from "@/lib/brand/head";

/** Client-safe. */

export const HOLD_COPY = {
  label: "Anything an assistant asks to send or publish waits for a person",
  on:
    `On: whatever a tool asks to send or publish (an agent, or an assistant working through a person's own connection, a ` +
    `manager's included) waits in Waiting for you until a person who may release it does so on its page, or sends it back ` +
    `with a reason. Nothing goes before then. Stopping is never held: anyone who may pause a send pauses it, and while the ` +
    `hold is on a person resumes it, on its page.`,
  off:
    `Off: a tool sends and publishes as its caller may (an agent as a manager would, an assistant as the person it works ` +
    `for), with nobody looking first, and what goes out cannot be called back. Each thing still records who let it go, and ` +
    `whether an agent did.`,
  suite:
    `Foxden Admin's switch, Let assistants run every tool without asking, decides whether an assistant asks its person ` +
    `before acting in every app. It does not lift this hold: while this is on, what an assistant asks ${HEAD.name} to ` +
    `send or publish still waits for a person here, whichever way that switch is set.`,
} as const;

export const HOLD_WHO = {
  managers: `Only a person who can manage ${HEAD.name} releases it or sends it back`,
  anyone: `Any person who can use ${HEAD.name} releases it or sends it back`,
  managersRelease: `Only a person who can manage ${HEAD.name} releases it; anyone may send it back`,
} as const;

/** "Waiting for you" only to a person who can answer it. */
export const waitingWords = (decide: boolean): string => (decide ? "Waiting for you" : "Waiting for a person");

/** The option for waiting rows says "Waiting"; the value and every query stay the state's own. */
export const stateFilterOptions = <S extends string>(states: readonly S[], copy: Readonly<Record<S, { label: string }>>) =>
  states.map((s) => ({ value: s, label: s === "waiting" ? "Waiting" : copy[s].label }));

export const waitsWords = (n: number, decide: boolean): string => `${n === 1 ? "waits" : "wait"} for ${decide ? "you" : "a person"}`;

/** What waits for someone else is no badge. */
export const homeWaitingCount = (w: { waiting: number; decide: number } | null | undefined): number => w?.decide ?? 0;

export const OTHERS_ANCHOR = "waiting-others";

export const HAND_ANCHOR = "waiting-by-hand";
export const HAND_TITLE = "To post by hand";

export const HOLD_REFUSE = {
  manage: `Only a person who can manage ${HEAD.name} can change whether what a tool asks to send or publish waits for a person.`,
  offByTool: "Turning the hold off is a person's, on Settings, Privacy: a tool that could switch it off could send past it.",
  rename: "The company's name is on every live page, form and email: while asks through a tool wait for a person, a person renames it on Settings, Sending.",
} as const;
