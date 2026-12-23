import type { Rendition, TargetCtx } from "./networks/types";

/**
 * What is up is written into the line's stage the moment it is known, so a crash, a lost answer or a publish again
 * starts at the first part not sent and never posts one twice.
 */

export interface SentPart {
  id: string;
  cid?: string;
  url: string;
  at: string;
}

/** A Mastodon key's hour runs from when it was first tried. */
export interface PartInFlight {
  key: string;
  at: string;
  stage: Record<string, unknown>;
  /** Sends the network did not take: each part has its own five. */
  tries?: number;
}

export interface ThreadStage {
  total: number;
  sent: SentPart[];
  next?: PartInFlight;
}

export const threadOf = (stage: Record<string, unknown>): ThreadStage => (stage.thread as ThreadStage | undefined) ?? { total: 0, sent: [] };

export const partsUp = (stage: Record<string, unknown>): number => threadOf(stage).sent.length;

/** From 0. The card, video and comment are not a reply's. */
export function partOf(r: Rendition, i: number): Rendition {
  const { parts, ...first } = r;
  if (!i) return { ...first, comment: null };
  const { video: _video, ...reply } = first;
  return { ...reply, ...parts![i - 1]!, card: null, comment: null };
}

export function partCtx(t: TargetCtx, thread: ThreadStage, save: (thread: ThreadStage) => Promise<void>): TargetCtx {
  const next = thread.next!;
  const root = thread.sent[0];
  const parent = thread.sent[thread.sent.length - 1];
  const ctx: TargetCtx = {
    postId: t.postId,
    accountId: t.accountId,
    key: next.key,
    stage: next.stage,
    firstAttemptAt: new Date(next.at),
    part: thread.sent.length + 1,
    ...(root && parent ? { replyTo: { root: { id: root.id, ...(root.cid ? { cid: root.cid } : {}) }, parent: { id: parent.id, ...(parent.cid ? { cid: parent.cid } : {}) } } } : {}),
    saveStage: async (stage) => {
      next.stage = stage;
      ctx.stage = stage;
      await save(thread);
    },
  };
  return ctx;
}

const span = (from: number, to: number) => (from === to ? `part ${from}` : `parts ${from} to ${to}`);

export function partFailed(up: number, total: number, why: string): string {
  return `Part ${up + 1} of ${total} did not go${up ? ` (${span(1, up)} ${up === 1 ? "is" : "are"} up)` : ""}. ${why}${up ? ` Publishing again sends ${span(up + 1, total)} only.` : ""}`;
}

export function partUnknown(up: number, total: number, why: string): string {
  return `Part ${up + 1} of ${total} is not known${up ? ` (${span(1, up)} ${up === 1 ? "is" : "are"} up)` : ""}. ${why} If part ${up + 1} is there, post any parts after it by hand and say it went; if it is not, say so and publish again: it carries on from part ${up + 1}.`;
}
