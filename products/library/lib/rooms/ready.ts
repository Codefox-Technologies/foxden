/**
 * Where a room stands (rooms redesign §1): Draft, Ready to share, Shared or Closed, and the checklist the builder
 * draws on the way to Ready, ending in "Share it" (the Share dialog), where people are added and sent. It replaces "Open", which turned green with nobody invited and its gated items
 * unreachable. Pure, so the header's chip, the builder's checklist and the Rooms list all read one answer.
 */

export const ROOM_STATES = ["draft", "ready", "shared", "closed"] as const;
export type RoomState = (typeof ROOM_STATES)[number];

/** What a person reads: a room is published, not "shared". The stored words stay, for the links that filter by them. */
export const ROOM_STATE_WORDS: Record<RoomState, string> = { draft: "Draft", ready: "Ready to publish", shared: "Published", closed: "Closed" };

/** Each state's tone (components/StateChip): a draft and a closed room are plain, ready is a fact worth seeing, shared is done. */
export const ROOM_STATE_TONE: Record<RoomState, "quiet" | "info" | "success"> = { draft: "quiet", ready: "info", shared: "success", closed: "quiet" };

export interface ReadinessFacts {
  /** A person published it (`publishRoom`, or an agent's room a person published). A room from before publishing was a step counts as published once a link has left. */
  published: boolean;
  /** Past its closing date. */
  closed: boolean;
  /** Live items. */
  items: number;
  /** Gated items no live step can open: locked for everyone, whatever a visitor does. */
  lockedForEveryone: number;
  /**
   * Items and steps that open only to an address a code proved (a document another product keeps, a signing or
   * verify-email step), while this Vulpes cannot email the code: locked for everyone too. 0 while email is set up.
   */
  needsMail: number;
  /** Live invitations. */
  people: number;
  /** Live invitations whose link has left: sent, copied, opened, or made by the old data room. */
  shared: number;
}

export interface Check {
  key: "content" | "access" | "share";
  label: string;
  /** What is done, or what is left, in a line. */
  words: string;
  status: "done" | "current" | "upcoming" | "error";
  /** Why it stops the room being published, for the Publish button, when that is not the general line. */
  blocked?: string;
}

/** Why a room that needs email cannot be published while this Vulpes cannot send it. */
export const MAIL_FIRST = "Email is not set up, so no visitor can prove their address to open what needs it: set up email first, or take those out.";

const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** The room's state and its checklist, from what it records. */
export function readiness(f: ReadinessFacts): { state: RoomState; checks: Check[] } {
  const content = f.items > 0;
  const access = f.lockedForEveryone === 0 && f.needsMail === 0;
  const people = f.people > 0;
  const shared = f.shared > 0;
  const out = f.published || shared;
  const state: RoomState = f.closed ? "closed" : out ? "shared" : content && access ? "ready" : "draft";
  const checks: Check[] = [
    { key: "content", label: "Content", words: content ? n(f.items, "item", "items") : "Add what the room shows", status: content ? "done" : "current" },
    {
      key: "access",
      label: "Access",
      words: f.lockedForEveryone
        ? `${n(f.lockedForEveryone, "item is", "items are")} locked for everyone`
        : f.needsMail
          ? `${n(f.needsMail, "thing in it needs", "things in it need")} email, which is not set up yet`
          : "Each item says when it opens",
      status: !access ? "error" : content ? "done" : "upcoming",
      ...(!f.lockedForEveryone && f.needsMail ? { blocked: MAIL_FIRST } : {}),
    },
    {
      key: "share",
      label: "Publish it",
      words: out ? (shared ? `Published; ${n(f.shared, "person has", "people have")} a link` : "Published") : people ? `Publish it to send ${n(f.people, "person", "people")} their link` : "Choose who can open it, then send them the link",
      status: out ? "done" : content && access ? "current" : "upcoming",
    },
  ];
  return { state, checks };
}

/** Why a room cannot be published yet, in a line for its Publish button, or null: it shows something, and nothing in it is shut for everyone. */
export function publishBlocked(checks: readonly Check[]): string | null {
  const of = (key: Check["key"]) => checks.find((c) => c.key === key)?.status;
  if (of("content") !== "done") return "Add what the room shows first.";
  if (of("access") === "error")
    return checks.find((c) => c.key === "access")?.blocked ?? "Something in it is locked for everyone: say when it opens, or take it out.";
  return null;
}
