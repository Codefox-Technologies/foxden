import { and, desc, eq, sql } from "drizzle-orm";
import { newId } from "@/common/ids";
import { features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { copilotMessages, copilotThreads, type CopilotProposal, type CopilotStep } from "@/db/schema";
import { renameLead } from "@/modules/leads/noun";
import type { GatewayRefusal } from "@/modules/llm/refusal";
import { getSettings } from "@/modules/settings/registry";
import type { TurnOutcome } from "./agent";
import { HISTORY_MAX, type HistoryMessage } from "./prompt";
import { RECORD_PREFIXES, RECORD_WORDS, recordHref, type ScreenPage } from "./screen";
import type { ToolAnswer } from "./tools";

/**
 * The CRM Copilot's chat history and the changes it proposed: the only thing
 * the copilot stores. A thread is its person's alone, so every read and write
 * here is scoped by the person's id, never by the thread id alone.
 */

/**
 * A refusal for a person, with the status a route answers it with, and for a
 * change already decided, how it stands now (so the panel can draw that).
 */
export class CopilotError extends Error {
  constructor(
    message: string,
    readonly status: 404 | 409,
    readonly proposal?: CopilotProposal,
  ) {
    super(message);
  }
}

/** The turns one person may start in a minute: a person types, a loop does not. */
export const TURNS_PER_MINUTE = 20;

/**
 * What the turn route says when Codefox Admin turns the model call down for a
 * reason only a manager can change, so nobody is told to try again.
 */
export const GATEWAY_REFUSED: Record<GatewayRefusal, string> = {
  ai_off: "AI is switched off for Fennec in Foxden Admin. A manager can turn it on in Admin's AI settings.",
  no_model: "Foxden Admin has no AI model set up for Fennec yet. A manager can set one up in Admin's AI settings.",
  limit: "Fennec has used its AI allowance in Foxden Admin for now. A manager can raise the limit in Admin's AI settings.",
};

/** What the turn route says when the chat already has a turn running (open in another tab). */
export const BUSY = "This chat is still answering in another tab. Wait for it, or start a new chat.";

/**
 * On for this instance: AI is configured (Codefox Admin connected), its module
 * is not switched off on the box (`DISABLED_MODULES=copilot`), and a manager has
 * not switched it off for the workspace (Settings, Pages). Pass the settings
 * when the caller already read them.
 */
export async function copilotOn(db: DbOrTx, settings?: { copilot: boolean }): Promise<boolean> {
  if (!features.llm() || !features.module("copilot")) return false;
  return (settings ?? (await getSettings(db))).copilot;
}

/**
 * How long a confirmed change may say "running" before it is shown as failed.
 * A tool answers in seconds; one still running after this never reported back
 * (the process stopped between the claim and the result), and without a limit
 * its chat would show a spinner forever.
 */
const STUCK_AFTER_MS = 5 * 60_000;
export const STUCK_TEXT = "This change never reported back, so it may or may not have been made. Check the record before you ask again.";

/** A proposal as the person is shown it: one stuck at running reads as failed. */
function shown(proposal: CopilotProposal, now = Date.now()): CopilotProposal {
  if (proposal.status !== "running" || now - Date.parse(proposal.startedAt ?? "") < STUCK_AFTER_MS) return proposal;
  return { ...proposal, status: "failed", result: { text: STUCK_TEXT, links: [] } };
}

/** How many chats the recent list shows. */
const THREADS_SHOWN = 20;
/** How many messages a reopened chat brings back. */
const MESSAGES_SHOWN = 200;

/** A thread's title: the first message's first line, cut at a word. */
function threadTitle(message: string): string {
  const line = message.split("\n").find((l) => l.trim())?.replace(/\s+/g, " ").trim() ?? "New chat";
  if (line.length <= 60) return line;
  const cut = line.slice(0, 60);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 30 ? cut.lastIndexOf(" ") : 60).trimEnd()}...`;
}

export async function listThreads(db: DbOrTx, userId: string) {
  return db
    .select({ id: copilotThreads.id, title: copilotThreads.title, updatedAt: copilotThreads.updatedAt })
    .from(copilotThreads)
    .where(eq(copilotThreads.userId, userId))
    .orderBy(desc(copilotThreads.updatedAt), desc(copilotThreads.id))
    .limit(THREADS_SHOWN);
}

/** One of the person's threads with its messages, oldest first; null when it is not theirs. */
export async function readThread(db: DbOrTx, userId: string, threadId: string) {
  const [thread] = await db
    .select({ id: copilotThreads.id, title: copilotThreads.title })
    .from(copilotThreads)
    .where(and(eq(copilotThreads.id, threadId), eq(copilotThreads.userId, userId)))
    .limit(1);
  if (!thread) return null;
  const messages = await db
    .select({
      id: copilotMessages.id,
      role: copilotMessages.role,
      content: copilotMessages.content,
      steps: copilotMessages.steps,
      proposal: copilotMessages.proposal,
      createdAt: copilotMessages.createdAt,
    })
    .from(copilotMessages)
    .where(eq(copilotMessages.threadId, threadId))
    .orderBy(desc(copilotMessages.createdAt), desc(copilotMessages.id))
    .limit(MESSAGES_SHOWN);
  return { thread, messages: messages.reverse().map((m) => ({ ...m, proposal: m.proposal && shown(m.proposal) })) };
}

/** A stored message as the next prompt reads it: a proposal says how it ended. */
function historyMessage(row: { role: string; content: string; proposal: CopilotProposal | null }): HistoryMessage {
  if (row.role === "user") return { role: "user", content: row.content };
  const p = row.proposal && shown(row.proposal);
  if (!p) return { role: "assistant", content: row.content };
  const ended =
    p.status === "pending" ? "not confirmed yet" : p.status === "cancelled" ? "cancelled by the person" : p.result?.text ?? p.status;
  return { role: "assistant", content: `${row.content}\n[Proposed ${p.tool} ${JSON.stringify(p.args)}: ${ended}]` };
}

/**
 * Store the person's message (in a new thread when none is named) and return
 * the conversation before it. A message that repeats the last one, still
 * unanswered, is a retry after a failed turn and is not stored twice. Null when
 * the named thread is not this person's.
 */
export async function beginTurn(
  db: DbOrTx,
  input: { userId: string; threadId?: string; message: string; screen: ScreenPage | null },
): Promise<{ threadId: string; history: HistoryMessage[] } | null> {
  return db.transaction(async (tx) => {
    let threadId = input.threadId;
    if (threadId) {
      const [own] = await tx
        .select({ id: copilotThreads.id })
        .from(copilotThreads)
        .where(and(eq(copilotThreads.id, threadId), eq(copilotThreads.userId, input.userId)))
        .limit(1);
      if (!own) return null;
      await tx.update(copilotThreads).set({ updatedAt: new Date() }).where(eq(copilotThreads.id, threadId));
    } else {
      threadId = newId("cpt");
      await tx.insert(copilotThreads).values({ id: threadId, userId: input.userId, title: threadTitle(input.message) });
    }
    const recent = await tx
      .select({ role: copilotMessages.role, content: copilotMessages.content, proposal: copilotMessages.proposal })
      .from(copilotMessages)
      .where(eq(copilotMessages.threadId, threadId))
      .orderBy(desc(copilotMessages.createdAt), desc(copilotMessages.id))
      .limit(HISTORY_MAX + 1);
    const retry = recent[0]?.role === "user" && recent[0].content === input.message;
    if (!retry) {
      await tx.insert(copilotMessages).values({
        id: newId("cpm"),
        threadId,
        role: "user",
        content: input.message,
        screen: input.screen as Record<string, unknown> | null,
      });
    }
    const earlier = (retry ? recent.slice(1) : recent).slice(0, HISTORY_MAX).reverse();
    return { threadId, history: earlier.map(historyMessage) };
  });
}

/** Store the copilot's reply: the answer, or the proposal waiting for its person. */
export async function saveReply(db: DbOrTx, threadId: string, outcome: TurnOutcome): Promise<string> {
  const id = newId("cpm");
  const proposal: CopilotProposal | null =
    outcome.kind === "proposal" ? { tool: outcome.tool, args: outcome.args, summary: outcome.summary, status: "pending" } : null;
  await db.insert(copilotMessages).values({
    id,
    threadId,
    role: "assistant",
    content: outcome.kind === "answer" ? outcome.text : outcome.summary,
    steps: outcome.steps satisfies CopilotStep[],
    proposal,
  });
  await db.update(copilotThreads).set({ updatedAt: new Date() }).where(eq(copilotThreads.id, threadId));
  return id;
}

/** What a confirmed change says it did, in the workspace's own word for a lead. */
const DONE: Record<string, string> = {
  add_note: "Note added.",
  create_task: "Task created.",
  complete_task: "Task completed.",
  create_lead: "Lead created.",
  update_lead: "Lead updated.",
  advance_lead_status: "Lead moved.",
  log_outreach: "Outreach logged.",
  update_contact: "Contact updated.",
  update_deal: "Opportunity updated.",
  move_deal_stage: "Opportunity moved.",
  set_meeting_outcome: "Meeting outcome saved.",
  send_agent_feedback: "Feedback sent to the agent.",
};

const RECORD_ID = new RegExp(`\\b(?:${Object.keys(RECORD_PREFIXES).join("|")})_[A-Za-z0-9]+\\b`, "g");

/** The records a change touched, as links: what it created first, then what it was about. */
function changeLinks(tool: string, args: Record<string, unknown>, text: string) {
  const ids = [...text.matchAll(RECORD_ID)].map((m) => m[0]);
  for (const value of Object.values(args)) if (typeof value === "string") ids.push(value);
  const links: { label: string; href: string }[] = [];
  for (const id of ids) {
    const href = recordHref(id);
    const prefix = id.slice(0, id.indexOf("_")) as keyof typeof RECORD_PREFIXES;
    if (!href || links.some((l) => l.href === href)) continue;
    links.push({ label: `Open ${RECORD_WORDS[RECORD_PREFIXES[prefix]].toLowerCase()}`, href });
  }
  if (tool === "create_task" || tool === "complete_task") links.push({ label: "Open tasks", href: "/tasks" });
  return links.slice(0, 3);
}

/** The tool's own refusal, out of `{ ok: false, error }` JSON when it answered that way. */
function refusalText(text: string): string {
  try {
    const parsed = JSON.parse(text) as { error?: unknown; message?: unknown };
    const said = typeof parsed?.error === "string" ? parsed.error : typeof parsed?.message === "string" ? parsed.message : null;
    if (said) return said.slice(0, 300);
  } catch {
    // Plain text: the scrubbed sentence the MCP layer wrote.
  }
  return text.slice(0, 300) || "The tool gave no reason.";
}

const DECIDED: Record<CopilotProposal["status"], string> = {
  pending: "",
  running: "This change is already being made.",
  done: "This change was already confirmed.",
  failed: "This change was already tried, and it did not go through.",
  cancelled: "This change was cancelled.",
};

/**
 * Confirm or cancel a proposed change, for the person it was proposed to and
 * only once: the claim is one conditional update on a pending status, so two
 * presses (or two tabs) cannot both run it. A confirm runs the tool as the
 * person through `run`, and stores what happened.
 */
export async function decideProposal(
  db: DbOrTx,
  input: {
    userId: string;
    messageId: string;
    decision: "confirm" | "cancel";
    run: (tool: string, args: Record<string, unknown>) => Promise<ToolAnswer>;
  },
): Promise<CopilotProposal> {
  const stored = async () => {
    const [row] = await db
      .select({ proposal: copilotMessages.proposal })
      .from(copilotMessages)
      .innerJoin(copilotThreads, eq(copilotThreads.id, copilotMessages.threadId))
      .where(and(eq(copilotMessages.id, input.messageId), eq(copilotThreads.userId, input.userId)))
      .limit(1);
    return row?.proposal ? shown(row.proposal) : null;
  };
  const proposal = await stored();
  if (!proposal) throw new CopilotError("There is no such proposal in your chats.", 404);
  // Read before the claim: once the change has run, nothing that can fail may
  // stand between it and recording that it ran.
  const { leadNoun } = await getSettings(db);

  const set = (patch: Partial<CopilotProposal>, onlyIfPending: boolean) =>
    db
      .update(copilotMessages)
      .set({ proposal: sql`${copilotMessages.proposal} || ${JSON.stringify(patch)}::jsonb` })
      .where(
        and(
          eq(copilotMessages.id, input.messageId),
          onlyIfPending ? sql`${copilotMessages.proposal} ->> 'status' = 'pending'` : undefined,
        ),
      )
      .returning({ proposal: copilotMessages.proposal });

  const [claimed] = await set(
    input.decision === "cancel" ? { status: "cancelled" } : { status: "running", startedAt: new Date().toISOString() },
    true,
  );
  if (!claimed?.proposal) {
    // As it stands now, not as first read: the press that beat this one may
    // have decided it a moment ago. The panel draws it from this.
    const now = (await stored()) ?? proposal;
    throw new CopilotError(DECIDED[now.status] || DECIDED.done, 409, now);
  }
  if (input.decision === "cancel") return claimed.proposal;

  let answer: ToolAnswer;
  try {
    answer = await input.run(proposal.tool, proposal.args);
  } catch {
    answer = { ok: false, text: "The change could not be made." };
  }
  const result = answer.ok
    ? {
        text: renameLead(DONE[proposal.tool] ?? "Done.", leadNoun),
        links: changeLinks(proposal.tool, proposal.args, answer.text).map((l) => ({ ...l, label: renameLead(l.label, leadNoun) })),
      }
    : { text: `That did not go through: ${refusalText(answer.text)}`, links: [] };
  const status = answer.ok ? "done" : "failed";
  const [saved] = await set({ status, result }, false);
  return saved?.proposal ?? { ...proposal, status, result };
}
