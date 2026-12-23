import { z } from "zod/v3";
import * as agents from "@/app/api/lead/agents/route";
import * as agentBack from "@/app/api/lead/agents/[userId]/back/route";
import * as forceOffline from "@/app/api/lead/agents/[userId]/force-offline/route";
import * as alerts from "@/app/api/lead/alerts/route";
import * as ack from "@/app/api/lead/alerts/[eventId]/ack/route";
import * as teamCallbacks from "@/app/api/lead/callbacks/route";
import * as reassign from "@/app/api/lead/callbacks/reassign/route";
import * as queue from "@/app/api/lead/queue/route";
import * as queueAction from "@/app/api/lead/queue/[visitId]/[action]/route";
import * as supervise from "@/app/api/lead/supervise/route";
import * as superviseAction from "@/app/api/lead/supervise/[id]/[action]/route";
import { DESTROY, READ, SET, WRITE, id, tool } from "./define";

const agent = { userId: { arg: "userId", describe: id("agent (usr_…)", "list_team_agents") } };
const visit = { visitId: { arg: "visitId", describe: id("waiting caller's visit", "list_waiting_callers") } };
const supervision = { id: { arg: "supervisionId", describe: id("supervision", "get_my_supervision") } };

/** The Team page: a lead's live view of the agents, the waiting callers, alerts, the team's callbacks and blind labelling. */
export const teamTools = [
  tool({ name: "list_team_agents", title: "The live team", screen: "/lead", route: agents, method: "GET", path: "/api/lead/agents", hints: READ,
    description: "Every agent with their live state (available, on a call, after the call, away, offline), the call they are on, who is listening in on it, and what Listen in, Coach and Join the call can each do on this call." }),
  tool({ name: "reset_agent_away", title: "Reset an agent's Away", screen: "/lead", route: agentBack, method: "POST", path: "/api/lead/agents/[userId]/back", params: agent,
    body: z.object({}).strict(), hints: SET, description: "Bring an agent who was set Away (missed calls) back, and reset their miss count." }),
  tool({ name: "force_agent_offline", title: "Take an agent offline", screen: "/lead", route: forceOffline, method: "POST", path: "/api/lead/agents/[userId]/force-offline",
    params: agent, body: z.object({ reason: z.string().trim().min(1).max(200) }).strict(), hints: DESTROY, confirm: "userId",
    description: "Take an agent offline: their Phone page stops taking calls, with a reason they are shown. On a call it waits (pending) until the call and its after-call form are done. Kept in the Activity log." }),
  tool({ name: "list_alerts", title: "Alerts", screen: "/lead", route: alerts, method: "GET", path: "/api/lead/alerts", hints: READ,
    description: "The last 7 days of alerts (long waits, missed calls, an agent going away …), open ones first." }),
  tool({ name: "acknowledge_alert", title: "Acknowledge an alert", screen: "/lead", route: ack, method: "POST", path: "/api/lead/alerts/[eventId]/ack",
    params: { eventId: { arg: "eventId", describe: id("alert event (evt_…)", "list_alerts") } }, body: z.object({}).strict(), hints: SET,
    description: "Acknowledge an alert, so the team sees someone has it. Kept in the Activity log." }),
  tool({ name: "list_team_callbacks", outside: true, title: "The team's callbacks", screen: "/lead", route: teamCallbacks, method: "GET", path: "/api/lead/callbacks", hints: READ,
    description: "Every open callback of the centre, and the active members they can be handed to." }),
  tool({ name: "reassign_callbacks", title: "Reassign callbacks", screen: "/lead", route: reassign, method: "POST", path: "/api/lead/callbacks/reassign", hints: SET,
    body: z.object({ ids: z.array(z.string().regex(/^cbk_[A-Za-z0-9]{16}$/)).min(1).max(200),
      to: z.discriminatedUnion("kind", [z.object({ kind: z.literal("team") }).strict(),
        z.object({ kind: z.literal("user"), userId: z.string().regex(/^usr_[A-Za-z0-9]{16}$/) }).strict()]) }).strict(),
    description: "Hand open callbacks to the whole team or to one member: all of them or none. Kept in the Activity log." }),
  tool({ name: "list_waiting_callers", title: "Waiting callers", screen: "/lead", route: queue, method: "GET", path: "/api/lead/queue", hints: READ,
    description: "Every caller waiting in a queue now, in the order they will be offered." }),
  tool({ name: "assign_waiting_caller", title: "Assign a waiting caller", screen: "/lead", route: queueAction, method: "POST", path: "/api/lead/queue/[visitId]/assign", at: { action: "assign" }, params: visit,
    body: z.object({ userId: z.string().regex(/^usr_[A-Za-z0-9]{16}$/).describe("An Available agent, from list_team_agents.") }).strict(), hints: WRITE,
    description: "Offer this waiting caller to one Available agent's Phone page; unanswered, the offer lapses and the caller goes back to everyone." }),
  tool({ name: "set_waiting_caller_priority", title: "Set a waiting caller's priority", screen: "/lead", route: queueAction, method: "POST", path: "/api/lead/queue/[visitId]/priority", at: { action: "priority" },
    params: visit, body: z.object({ priority: z.union([z.literal(0), z.literal(50), z.literal(100)]).describe("0 Normal, 50 High, 100 Urgent.") }).strict(), hints: SET,
    description: "Move a waiting caller up the queue: offers go by priority first, then by how long they have waited." }),
  tool({ name: "take_waiting_caller", title: "Take a waiting caller", screen: "/lead", route: queueAction, method: "POST", path: "/api/lead/queue/[visitId]/pull", at: { action: "pull" }, params: visit,
    body: z.object({}).strict(), hints: WRITE,
    description: "Take call: send this waiting caller to your own Phone page, which must be signed in and Available, and takes it at once. Answering is your Phone page's (it carries the audio); to give the caller to an agent instead, use assign_waiting_caller." }),
  tool({ name: "get_my_supervision", title: "My listening in", screen: "/lead", route: supervise, method: "GET", path: "/api/lead/supervise", hints: READ,
    description: "The call you are listening in on (Listen in, Coach or Join the call), or one that ended in the last minute and why." }),
  tool({ name: "set_supervision_mode", title: "Listen in, coach or join the call", screen: "/lead", route: superviseAction, method: "POST", path: "/api/lead/supervise/[id]/mode", at: { action: "mode" },
    params: supervision, body: z.object({ mode: z.enum(["listen", "whisper", "barge"]) }).strict(), hints: SET,
    description: "Switch the call your browser is listening in on between Listen in (`listen`), Coach (`whisper`: the agent hears you) and Join the call (`barge`: everyone does). Starting to listen in stays in the browser, which carries the audio." }),
  tool({ name: "end_supervision", title: "Stop listening in", screen: "/lead", route: superviseAction, method: "POST", path: "/api/lead/supervise/[id]/end", at: { action: "end" }, params: supervision,
    body: z.object({}).strict(), hints: SET,
    description: "Stop listening in on a call, coaching or joined (the supervision from get_my_supervision). The call goes on without you; stopping twice is harmless." }),
];
