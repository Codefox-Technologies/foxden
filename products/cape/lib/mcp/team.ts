import { z } from "zod/v3";
import * as agents from "@/app/api/lead/agents/route";
import * as agentBack from "@/app/api/lead/agents/[userId]/back/route";
import * as forceOffline from "@/app/api/lead/agents/[userId]/force-offline/route";
import * as alerts from "@/app/api/lead/alerts/route";
import * as ack from "@/app/api/lead/alerts/[eventId]/ack/route";
import * as teamCallbacks from "@/app/api/lead/callbacks/route";
import * as reassign from "@/app/api/lead/callbacks/reassign/route";
import * as labels from "@/app/api/lead/labels/route";
import * as nextLabel from "@/app/api/lead/labels/next/route";
import * as queue from "@/app/api/lead/queue/route";
import * as assign from "@/app/api/lead/queue/[visitId]/assign/route";
import * as priority from "@/app/api/lead/queue/[visitId]/priority/route";
import * as pull from "@/app/api/lead/queue/[visitId]/pull/route";
import * as supervise from "@/app/api/lead/supervise/route";
import * as superviseEnd from "@/app/api/lead/supervise/[id]/end/route";
import * as superviseMode from "@/app/api/lead/supervise/[id]/mode/route";
import { DESTROY, READ, SET, WRITE, id, tool } from "./define";

const agent = { userId: { arg: "userId", describe: id("agent (usr_…)", "list_team_agents") } };
const visit = { visitId: { arg: "visitId", describe: id("waiting caller's visit", "list_waiting_callers") } };
const supervision = { id: { arg: "supervisionId", describe: id("supervision", "get_my_supervision") } };

/** The Team page: a lead's live view of the agents, the waiting callers, alerts, the team's callbacks and blind labelling. */
export const teamTools = [
  tool({ name: "list_team_agents", title: "The live team", screen: "/lead", route: agents, method: "GET", path: "/api/lead/agents", hints: READ,
    description: "Every agent with their live state (available, on a call, wrap-up, away, offline), the call they are on, who is monitoring it, and what each monitoring mode can do on this line." }),
  tool({ name: "reset_agent_away", title: "Reset an agent's Away", screen: "/lead", route: agentBack, method: "POST", path: "/api/lead/agents/[userId]/back", params: agent,
    body: z.object({}).strict(), hints: SET, description: "Bring an agent who was set Away (missed calls) back, and reset their miss count." }),
  tool({ name: "force_agent_offline", title: "Force an agent offline", screen: "/lead", route: forceOffline, method: "POST", path: "/api/lead/agents/[userId]/force-offline",
    params: agent, body: z.object({ reason: z.string().trim().min(1).max(200) }).strict(), hints: DESTROY, confirm: "userId",
    description: "Sign an agent's console out of taking calls, with a reason they are shown. On a call it waits (pending) until the call and its wrap-up end. Access-logged." }),
  tool({ name: "list_alerts", title: "Alerts", screen: "/lead", route: alerts, method: "GET", path: "/api/lead/alerts", hints: READ,
    description: "The last 7 days of alerts (long waits, missed calls, an agent going away …), open ones first." }),
  tool({ name: "acknowledge_alert", title: "Acknowledge an alert", screen: "/lead", route: ack, method: "POST", path: "/api/lead/alerts/[eventId]/ack",
    params: { eventId: { arg: "eventId", describe: id("alert event (evt_…)", "list_alerts") } }, body: z.object({}).strict(), hints: SET,
    description: "Acknowledge an alert, so the team sees someone has it. Access-logged." }),
  tool({ name: "list_team_callbacks", outside: true, title: "The team's callbacks", screen: "/lead", route: teamCallbacks, method: "GET", path: "/api/lead/callbacks", hints: READ,
    description: "Every open callback of the tenant, and the active members they can be handed to." }),
  tool({ name: "reassign_callbacks", title: "Reassign callbacks", screen: "/lead", route: reassign, method: "POST", path: "/api/lead/callbacks/reassign", hints: SET,
    body: z.object({ ids: z.array(z.string().regex(/^cbk_[A-Za-z0-9]{16}$/)).min(1).max(200),
      to: z.discriminatedUnion("kind", [z.object({ kind: z.literal("team") }).strict(),
        z.object({ kind: z.literal("user"), userId: z.string().regex(/^usr_[A-Za-z0-9]{16}$/) }).strict()]) }).strict(),
    description: "Hand open callbacks to the whole team or to one member: all of them or none. Access-logged." }),
  tool({ name: "get_next_call_to_label", outside: true, title: "Next call to label", screen: "/lead/label", route: nextLabel, method: "GET", path: "/api/lead/labels/next", hints: READ,
    description: "The next call for you to label blind: its transcript and its outcome set, nothing else (no AI suggestion, no saved outcome, no agent). The read is access-logged." }),
  tool({ name: "label_call_outcome", title: "Label a call's outcome", screen: "/lead/label", route: labels, method: "POST", path: "/api/lead/labels", hints: WRITE,
    body: z.object({ interactionId: z.string().regex(/^int_[A-Za-z0-9]{16}$/), transcriptId: z.string().regex(/^trn_[A-Za-z0-9]{16}$/),
      outcome: z.string().regex(/^[a-z_]{1,40}$/).describe("An outcome of the call's own set, or `unclear`.") }).strict(),
    description: "Save your blind label of a call from get_next_call_to_label. Refused on a call you took, a second label, or an outcome outside its set." }),
  tool({ name: "list_waiting_callers", title: "Waiting callers", screen: "/lead", route: queue, method: "GET", path: "/api/lead/queue", hints: READ,
    description: "Every caller waiting in a queue now, in the order they will be offered." }),
  tool({ name: "assign_waiting_caller", title: "Assign a waiting caller", screen: "/lead", route: assign, method: "POST", path: "/api/lead/queue/[visitId]/assign", params: visit,
    body: z.object({ userId: z.string().regex(/^usr_[A-Za-z0-9]{16}$/).describe("An Available agent, from list_team_agents.") }).strict(), hints: WRITE,
    description: "Offer this waiting caller to one Available agent's console; unanswered, the offer lapses and the caller goes back to everyone." }),
  tool({ name: "set_waiting_caller_priority", title: "Set a waiting caller's priority", screen: "/lead", route: priority, method: "POST", path: "/api/lead/queue/[visitId]/priority",
    params: visit, body: z.object({ priority: z.union([z.literal(0), z.literal(50), z.literal(100)]).describe("0 Normal, 50 High, 100 Urgent.") }).strict(), hints: SET,
    description: "Move a waiting caller up the queue: offers go by priority first, then by how long they have waited." }),
  tool({ name: "take_waiting_caller", title: "Take a waiting caller", screen: "/lead", route: pull, method: "POST", path: "/api/lead/queue/[visitId]/pull", params: visit,
    body: z.object({}).strict(), hints: WRITE,
    description: "Take call: send this waiting caller to your own console, which must be signed in and Available, and takes it at once. Answering is your console's (it carries the audio); to give the caller to an agent instead, use assign_waiting_caller." }),
  tool({ name: "get_my_supervision", title: "My monitoring", screen: "/lead", route: supervise, method: "GET", path: "/api/lead/supervise", hints: READ,
    description: "The call you are monitoring (listen, whisper or barge), or one that ended in the last minute and why." }),
  tool({ name: "set_supervision_mode", title: "Change monitoring mode", screen: "/lead", route: superviseMode, method: "POST", path: "/api/lead/supervise/[id]/mode",
    params: supervision, body: z.object({ mode: z.enum(["listen", "whisper", "barge"]) }).strict(), hints: SET,
    description: "Switch the monitoring your browser is joined to between Listen, Whisper (the agent hears you) and Barge (everyone does). Starting to monitor stays in the browser, which carries the audio." }),
  tool({ name: "end_supervision", title: "Stop monitoring", screen: "/lead", route: superviseEnd, method: "POST", path: "/api/lead/supervise/[id]/end", params: supervision,
    body: z.object({}).strict(), hints: SET,
    description: "Stop monitoring a call you are listening to, whispering into or barging into (the supervision from get_my_supervision). The call goes on without you; stopping twice is harmless." }),
];
