import { z } from "zod/v3";
import * as callbacks from "@/app/api/callbacks/route";
import * as callbackAction from "@/app/api/callbacks/[id]/[action]/route";
import * as worklist from "@/app/api/worklist/route";
import * as itemAction from "@/app/api/worklist/[id]/[action]/route";
import { SET, WRITE, READ, id, tool } from "./define";

const item = { id: { arg: "itemId", describe: id("follow-up (wli_…)", "list_worklist") } };

/** The worklist (missed calls and voicemails) and callbacks. */
export const worklistTools = [
  tool({ name: "list_worklist", outside: true, title: "Follow-ups: missed calls and voicemails", screen: "/worklist", route: worklist, method: "GET", path: "/api/worklist", hints: READ,
    query: z.object({ state: z.enum(["done"]).optional().describe("Leave out for open and taken ones; `done` for the ones finished in the last 7 days.") }),
    description: "Follow-ups' missed calls and voicemails, waiting or taken, newest first: the list every signed-in member shares." }),
  tool({ name: "claim_worklist_item", title: "Take a missed call or voicemail", screen: "/worklist", route: itemAction, method: "POST", path: "/api/worklist/[id]/claim", at: { action: "claim" }, params: item, hints: SET,
    description: "Take a missed call or voicemail (\"I'll take it\"), so colleagues see you have it. Refused when someone else has it." }),
  tool({ name: "release_worklist_item", title: "Give back a missed call or voicemail", screen: "/worklist", route: itemAction, method: "POST", path: "/api/worklist/[id]/release", at: { action: "release" }, params: item, hints: SET,
    description: "Give back a missed call or voicemail you took, so anyone can take it." }),
  tool({ name: "complete_worklist_item", title: "Mark a missed call or voicemail done", screen: "/worklist", route: itemAction, method: "POST", path: "/api/worklist/[id]/done", at: { action: "done" }, params: item, hints: WRITE,
    body: z.object({ note: z.string().max(500).optional().describe("What was done, for the record.") }).strict(),
    description: "Mark a missed call or voicemail done without calling back, with an optional note." }),
  tool({ name: "list_my_callbacks", outside: true, title: "My callbacks", screen: "/worklist", route: callbacks, method: "GET", path: "/api/callbacks", hints: READ,
    query: z.object({ state: z.enum(["done"]).optional().describe("Leave out for open callbacks; `done` for the ones closed in the last 7 days.") }),
    description: "The callbacks offered to you (your personal ones and every team one), open (pending, due or being called), and how many are due." }),
  tool({ name: "complete_callback", title: "Mark a callback done", screen: "/worklist", route: callbackAction, method: "POST", path: "/api/callbacks/[id]/done", at: { action: "done" },
    params: { id: { arg: "callbackId", describe: id("callback (cbk_…)", "list_my_callbacks or list_team_callbacks") } }, hints: SET,
    description: "Mark a callback done without calling: your own personal one, any team one, or any at all for a team lead or manager; never while its call is live." }),
  tool({ name: "reschedule_callback", title: "Reschedule a callback", screen: "/worklist", route: callbackAction, method: "POST", path: "/api/callbacks/[id]/reschedule", at: { action: "reschedule" },
    params: { id: { arg: "callbackId", describe: id("callback (cbk_…)", "list_my_callbacks or list_team_callbacks") } }, hints: SET,
    body: z.object({
      dueAt: z.string().datetime().describe("The new time it is due, as a UTC ISO instant. At least a minute from now and at most 28 days ahead, inside the number's opening hours."),
      requested: z.boolean().optional().describe("The person asked to be called at this time (it lets a sales call fall in their own slot outside sales hours). Defaults to false."),
    }).strict(),
    description: "Move an open callback (pending or due) to another time: your own personal one, any team one, or any for a team lead or manager; never while it is being called. Refused with the reason when the number is closed then or the time is out of range." }),
];
