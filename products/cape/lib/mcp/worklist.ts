import { z } from "zod/v3";
import * as callbacks from "@/app/api/callbacks/route";
import * as callbackDone from "@/app/api/callbacks/[id]/done/route";
import * as worklist from "@/app/api/worklist/route";
import * as claim from "@/app/api/worklist/[id]/claim/route";
import * as done from "@/app/api/worklist/[id]/done/route";
import * as release from "@/app/api/worklist/[id]/release/route";
import { SET, WRITE, READ, id, tool } from "./define";

const item = { id: { arg: "itemId", describe: id("worklist item (wli_…)", "list_worklist") } };

/** The worklist (missed calls and voicemails) and callbacks. */
export const worklistTools = [
  tool({ name: "list_worklist", outside: true, title: "List the worklist", screen: "/worklist", route: worklist, method: "GET", path: "/api/worklist", hints: READ,
    query: z.object({ state: z.enum(["done"]).optional().describe("Leave out for open and claimed items; `done` for finished ones.") }),
    description: "The tenant's missed calls and voicemails, open and claimed first, newest first: the worklist every signed-in member shares." }),
  tool({ name: "claim_worklist_item", title: "Claim a worklist item", screen: "/worklist", route: claim, method: "POST", path: "/api/worklist/[id]/claim", params: item, hints: SET,
    description: "Claim a missed call or voicemail as yours, so colleagues see you have it. Refused when someone else holds it." }),
  tool({ name: "release_worklist_item", title: "Release a worklist item", screen: "/worklist", route: release, method: "POST", path: "/api/worklist/[id]/release", params: item, hints: SET,
    description: "Hand back a worklist item you claimed, so anyone can take it." }),
  tool({ name: "complete_worklist_item", title: "Mark a worklist item done", screen: "/worklist", route: done, method: "POST", path: "/api/worklist/[id]/done", params: item, hints: WRITE,
    body: z.object({ note: z.string().max(500).optional().describe("What was done, for the record.") }).strict(),
    description: "Mark a missed call or voicemail done without calling back, with an optional note." }),
  tool({ name: "list_my_callbacks", outside: true, title: "My callbacks", screen: "/worklist", route: callbacks, method: "GET", path: "/api/callbacks", hints: READ,
    description: "The callbacks offered to you (your personal ones and every team one), open (pending, due or being called), and how many are due." }),
  tool({ name: "complete_callback", title: "Mark a callback done", screen: "/worklist", route: callbackDone, method: "POST", path: "/api/callbacks/[id]/done",
    params: { id: { arg: "callbackId", describe: id("callback (cbk_…)", "list_my_callbacks or list_team_callbacks") } }, hints: SET,
    description: "Mark a callback done without calling: your own personal one, any team one, or any at all for a lead or manager; never while its call is live." }),
];
