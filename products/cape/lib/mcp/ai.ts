import { z } from "zod/v3";
import * as policy from "@/app/api/admin/ai-policy/route";
import * as jobs from "@/app/api/admin/ai/jobs/route";
import * as retry from "@/app/api/admin/ai/jobs/[id]/retry/route";
import * as neverSend from "@/app/api/admin/ai/never-send/route";
import * as neverSendOne from "@/app/api/admin/ai/never-send/[id]/route";
import { aiPolicyPut, neverSendPost } from "@/lib/ai/policy";
import { PHONE } from "@/lib/place-names";
import { DESTROY, READ, SET, WRITE, id, tool } from "./define";

/** Settings → Recording and AI: whether calls are transcribed, redacted and summarised, the jobs, and the numbers never sent to AI. */
export const aiTools = [
  tool({ name: "get_ai_policy", title: "AI policy", screen: "/admin/recording", route: policy, method: "GET", path: "/api/admin/ai-policy", hints: READ,
    description: `${PHONE}'s AI switches (transcribe, redact, summarise) and what Foxden Admin provides for them (models, limits, whether it can).` }),
  tool({ name: "set_ai_policy", title: "Set the AI policy", screen: "/admin/recording", route: policy, method: "PUT", path: "/api/admin/ai-policy", body: aiPolicyPut, hints: SET,
    description: "Switch transcription, redaction and summaries. Turning redaction off needs `confirmRedactOff`. A refusal is worded. Kept in the Activity log." }),
  tool({ name: "list_ai_jobs", title: "AI jobs", screen: "/admin/recording", route: jobs, method: "GET", path: "/api/admin/ai/jobs", hints: READ,
    query: z.object({ status: z.enum(["pending", "running", "done", "failed", "dead"]).optional() }),
    description: "Transcription and summary jobs, newest first: status and codes, never transcript text." }),
  tool({ name: "retry_ai_job", title: "Retry an AI job", screen: "/admin/recording", route: retry, method: "POST", path: "/api/admin/ai/jobs/[id]/retry",
    params: { id: { arg: "jobId", describe: id("AI job", "list_ai_jobs") } }, hints: { ...WRITE, openWorld: true },
    description: "Run a failed or dead AI job again (the call is judged again first). It spends AI usage through Foxden Admin." }),
  tool({ name: "list_never_send_numbers", title: "Never send to AI", screen: "/admin/recording", route: neverSend, method: "GET", path: "/api/admin/ai/never-send", hints: READ,
    description: "The numbers whose calls are never sent to AI." }),
  tool({ name: "add_never_send_number", title: "Never send a number to AI", screen: "/admin/recording", route: neverSend, method: "POST", path: "/api/admin/ai/never-send", body: neverSendPost, hints: WRITE,
    description: "Never send calls with this number to AI (transcripts or summaries), with an optional reason." }),
  tool({ name: "remove_never_send_number", title: "Allow a number to AI again", screen: "/admin/recording", route: neverSendOne, method: "DELETE", path: "/api/admin/ai/never-send/[id]",
    params: { id: { arg: "entryId", describe: id("never-send entry", "list_never_send_numbers") } }, hints: DESTROY, confirm: "entryId",
    description: "Take a number off the never-send list, so its calls may go to AI again." }),
];
