import { businessTimeZone } from "@/config/env";
import { db } from "@/db/client";
import { activeAgentNames } from "@/modules/auth/members";
import { renameLead } from "@/modules/leads/noun";
import { fennecGatewayClient } from "@/modules/llm/gateway-node";
import { gatewayRefusal } from "@/modules/llm/refusal";
import { getSettings } from "@/modules/settings/registry";
import { runTurn, type TurnLine } from "./agent";
import { RECORD_READERS, RECORD_WORDS, type ScreenPage } from "./screen";
import { BUSY, GATEWAY_REFUSED, beginTurn, decideProposal, saveReply } from "./service";
import { connectCopilotTools, type CopilotTools } from "./tools";

/**
 * The chats with a turn running now. A second turn on one of them (the same
 * chat open in two tabs) would store its question and answer between the
 * first one's, and the next prompt would pair each answer with the wrong
 * question. ponytail: one process's memory, the same assumption rateLimit
 * makes; a second app container would need the claim in the database (a
 * running_since column on copilot_threads).
 */
const RUNNING = new Set<string>();

export interface CopilotTurnInput {
  user: { id: string; name: string; role: string };
  threadId?: string;
  message: string;
  /** The page the person is on, and the ones they came through; null and none for a turn with no screen. */
  screen: ScreenPage | null;
  visited: Array<ScreenPage & { at: string }>;
}

/**
 * One CRM Copilot turn, each line handed to `send` as it happens: the thread, each tool step as it starts and ends,
 * then the answer or the proposal (or an error sentence). The `/api/copilot/turn` route streams the lines to the
 * panel; `ask_copilot` collects them. The caller has checked the copilot is on and the person's rate.
 */
export async function runCopilotTurn(input: CopilotTurnInput, send: (line: TurnLine) => void): Promise<void> {
  const client = fennecGatewayClient();
  const { screen, visited } = input;
  let tools: CopilotTools | undefined;
  let held: string | undefined;
  // Synchronous, so two turns sent together cannot both pass it.
  const hold = (threadId: string) => {
    if (RUNNING.has(threadId)) return false;
    RUNNING.add(threadId);
    held = threadId;
    return true;
  };
  try {
    // Checked before anything is stored, so a busy chat does not take the
    // message. No gateway at all is a 404 above (`copilotOn`).
    if (input.threadId && !hold(input.threadId)) {
      send({ type: "error", text: BUSY });
      return;
    }
    const turn = await beginTurn(db, { userId: input.user.id, threadId: input.threadId, message: input.message, screen });
    if (!turn) {
      send({ type: "error", text: "That chat is not one of yours any more. Start a new one." });
      return;
    }
    // A new chat: nobody can know its id before the line below sends it.
    if (!held) hold(turn.threadId);
    send({ type: "thread", threadId: turn.threadId });

    const [settings, connected, agents] = await Promise.all([
      getSettings(db),
      connectCopilotTools({ userId: input.user.id, role: input.user.role }),
      activeAgentNames(db),
    ]);
    tools = connected;
    const reader = screen?.recordType && screen.recordId ? RECORD_READERS[screen.recordType] : null;
    const outcome = await runTurn({
      client,
      tools,
      onEvent: send,
      preload:
        reader && screen?.recordType && screen.recordId
          ? {
              tool: reader.tool,
              args: { [reader.arg]: screen.recordId },
              label: renameLead(`Reading the ${RECORD_WORDS[screen.recordType].toLowerCase()}`, settings.leadNoun),
            }
          : null,
      context: {
        person: { id: input.user.id, name: input.user.name, role: input.user.role },
        instance: {
          leadNoun: settings.leadNoun,
          opportunityNoun: settings.opportunityNoun,
          partnerNoun: settings.partnerNoun,
          agents,
          currencies: settings.currencies,
          defaultCurrency: settings.defaultCurrency,
          timeZone: businessTimeZone(),
          now: new Date(),
        },
        screen,
        visited,
        history: turn.history,
        message: input.message,
      },
    });
    const messageId = await saveReply(db, turn.threadId, outcome);
    send(
      outcome.kind === "answer"
        ? { type: "answer", messageId, text: outcome.text }
        : { type: "proposal", messageId, tool: outcome.tool, summary: outcome.summary, args: outcome.args },
    );
  } catch (err) {
    // Admin refusing (AI off for Fennec, no model, a limit) is not passing:
    // say who fixes it instead of "try again".
    const refusal = gatewayRefusal(err);
    if (refusal) {
      console.warn(`[copilot] gateway refused the turn: ${err instanceof Error ? err.message : refusal}`);
      send({ type: "error", text: GATEWAY_REFUSED[refusal] });
    } else {
      console.error("[copilot] turn failed:", err);
      send({ type: "error", text: "The copilot could not finish that just now. Try again in a moment." });
    }
  } finally {
    if (held) RUNNING.delete(held);
    await tools?.close().catch(() => undefined);
  }
}

/**
 * Confirm or cancel a change the copilot proposed (the panel's two buttons, `/api/copilot/proposals/<id>`, and
 * `decide_copilot_proposal`): a confirmed one runs as the person, through the same in-process tools, and only while
 * it is still a change they may make here.
 */
export function decideCopilotProposal(input: { userId: string; role: string; messageId: string; decision: "confirm" | "cancel" }) {
  return decideProposal(db, {
    userId: input.userId,
    messageId: input.messageId,
    decision: input.decision,
    run: async (tool, args) => {
      const tools = await connectCopilotTools({ userId: input.userId, role: input.role });
      try {
        if (!tools.catalogue.some((t) => t.name === tool && t.write)) {
          return { ok: false, text: "This change is not one you can make here any more." };
        }
        return await tools.call(tool, args);
      } finally {
        await tools.close().catch(() => undefined);
      }
    },
  });
}
