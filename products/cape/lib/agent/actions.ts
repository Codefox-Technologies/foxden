import { z } from "zod/v3";
import { agentRef, consoleUser, readJson, refused, unavailable } from "@/lib/agent/api";
import { agentHold } from "@/lib/agent/session";
import { CONSULT_NOTE_MAX } from "@/lib/engine/consult";
import { TRANSFER_NOTE_MAX } from "@/lib/engine/transfer";
import { acceptOffer, agentBack, consultColleague, declineOffer, hangUpCall, holdCustomer, leaveCall, noteLine, recordingPauseAction, releaseAccept,
  transferCall } from "@/lib/voice/inbound";

type Ref = z.infer<typeof agentRef>;
type Step = (req: Request, userId: string) => Promise<Response>;
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

function step<T extends Ref, R extends { status: string }>(body: z.ZodType<T>, decide: (args: T & { userId: string }) => Promise<R>,
  answer: (reply: Exclude<R, { status: "refused" }>, input: T) => Response | Promise<Response> = () => json({ ok: true })): Step {
  return async (req, userId) => {
    const input = await readJson(req, body);
    if (input instanceof Response) return input;
    let reply: R;
    try { reply = await decide({ ...input, userId }); } catch (error) { return unavailable(error); }
    if (reply.status === "refused") return refused(userId, input, (reply as unknown as { reason: string }).reason);
    return answer(reply as Exclude<R, { status: "refused" }>, input);
  };
}

const interactionId = z.string().regex(/^int_[A-Za-z0-9]{16}$/);
const onCall = agentRef.extend({ interactionId }).strict();
const agent = z.object({ kind: z.literal("agent"), userId: z.string().regex(/^usr_[A-Za-z0-9]{16}$/) }).strict();
/** There is no way to name a number here: only an allowlisted one, by its id. */
const external = z.object({ kind: z.literal("external"), destinationId: z.string().regex(/^xtd_[A-Za-z0-9]{16}$/) }).strict();
const queue = z.object({ kind: z.literal("queue"), queueId: z.string().regex(/^que_[A-Za-z0-9]{16}$/) }).strict();

const ACTIONS: Record<string, Step> = {
  accept: step(onCall, acceptOffer, r => json({ joinToken: r.joinToken, expiresAt: r.expiresAt, interactionId: r.interactionId })),

  back: step(agentRef, agentBack, r => json(r)),

  /**
   * The engine puts the caller on hold and offers the call to the colleague alone; how it goes rides `GET /api/agent/status`.
   * `consult_unproven`: a line where a held caller is not proven cut off from the room.
   */
  consult: step(agentRef.extend({ interactionId, target: z.discriminatedUnion("kind", [agent, external]), note: z.string().max(CONSULT_NOTE_MAX).optional() }).strict(),
    a => consultColleague({ ...a, note: a.note?.trim() || null }), r => json({ consultId: r.consultId }, 202)),

  /**
   * A transfer target's decline starts the return path at once; an ordinary queue offer is hidden from this agent for 60 s.
   * Idempotent: an offer already gone is still 200.
   */
  decline: step(onCall, declineOffer),

  /** The agent ends the call, for the customer too: recorded before the browser disconnects. */
  hangup: step(onCall, hangUpCall),

  /**
   * `held` is what was decided; the provider confirms it later. `capInSeconds` is by the database's clock, null when no capped hold
   * is open.
   */
  hold: step(agentRef.extend({ interactionId, hold: z.boolean() }).strict(), holdCustomer, async (r, input) => {
    const hold = r.held ? await agentHold(input.agentSessionId).catch(() => null) : null;
    return json({ ok: true, held: r.held, capInSeconds: hold && "capInSeconds" in hold ? hold.capInSeconds : null });
  }),

  /**
   * The caller's call goes on: the originator leaving a consult hands the caller over, the colleague leaving ends the consult,
   * either leaving a three-way leaves the other the call. 409 not_shared: nobody else is on it.
   */
  leave: step(onCall, leaveCall),

  /** Down, the console takes no offers and stops counting as present or available at once. */
  line: step(agentRef.extend({ up: z.boolean(), reason: z.string().max(200).nullable() }).strict(), noteLine),

  /**
   * A "sensitive details" pause, never a PCI claim. The answer is what was decided; whether the provider has paused rides
   * `GET /api/agent/status` (`recording`). Pause on a paused call is the same pause.
   */
  recording: step(agentRef.extend({ interactionId, action: z.enum(["pause", "resume"]) }).strict(), recordingPauseAction, r => json({ pauseId: r.pauseId }, 202)),

  /** Idempotent; `joined` says the member did reach the room. */
  release: step(agentRef.extend({ interactionId, reason: z.enum(["no-leg", "line-down"]) }).strict(), releaseAccept, r => json({ ok: true, joined: r.joined })),

  transfer: step(agentRef.extend({ interactionId, target: z.discriminatedUnion("kind", [agent, queue, external]), note: z.string().max(TRANSFER_NOTE_MAX).optional() }).strict(),
    a => transferCall({ ...a, note: a.note?.trim() || null }), r => json({ transferId: r.transferId }, 202)),
};

export async function agentAction(req: Request, action: string): Promise<Response> {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  return Object.hasOwn(ACTIONS, action) ? ACTIONS[action](req, user.id) : json({ code: "not_found" }, 404);
}
