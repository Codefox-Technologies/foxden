import { z } from "zod/v3";
import * as calls from "@/app/api/calls/route";
import * as call from "@/app/api/calls/[id]/route";
import * as caller from "@/app/api/calls/[id]/caller/route";
import * as transcript from "@/app/api/calls/[id]/transcript/route";
import * as audio from "@/app/api/recordings/[segmentId]/audio/route";
import * as peaks from "@/app/api/recordings/[segmentId]/peaks/route";
import { CALL_SEARCH_DAYS } from "@/lib/calls/query";
import { env } from "@/lib/config/env";
import { MAX_PEAK_BUCKETS } from "@/lib/recording/peaks";
import { READ, id, tool } from "./define";

const segment = { segmentId: { arg: "segmentId", describe: id("recording segment (rsg_…)", "get_call's recording") } };
const callId = { id: { arg: "interactionId", describe: id("call (int_…)", "list_calls") } };

/** Calls: the record of every call, its recording, its transcript and AI summary, and the caller's history. */
export const callTools = [
  tool({ name: "list_calls", outside: true, title: "List calls", screen: "/calls", route: calls, method: "GET", path: "/api/calls", hints: READ,
    query: z.object({ limit: z.number().int().min(1).max(500).optional().describe("How many, newest first (default 50)."),
      query: z.string().max(100).optional().describe(`Only calls from the last ${CALL_SEARCH_DAYS} days matching this text: part of the caller's or dialled number, the name or company Fennec has on it, the line, the client or the agent (case-insensitive). Transcripts are not searched.`) }),
    description: "Recent calls, newest first, as the Calls page lists them: an agent sees the calls she was on; a team lead and a manager see every call. Search them by the caller's phone number or name with query. `zone` is the centre's reporting time zone." }),
  tool({ name: "get_call", outside: true, title: "Get a call", screen: "/calls/[id]", route: call, method: "GET", path: "/api/calls/[id]", params: callId, hints: READ,
    decorate: (data, args) => {
      const rec = data.recording as { segmentId?: string } | null | undefined;
      const base = env().BASE_URL;
      return { ...data, pageUrl: `${base}/calls/${encodeURIComponent(String(args.interactionId))}`,
        ...(rec?.segmentId ? { recording: { ...rec, audioUrl: `${base}/api/recordings/${encodeURIComponent(rec.segmentId)}/audio` } } : {}) };
    },
    description: "One call's detail: its timeline, legs, outcome, notes and its recording's metadata, under the same scope as list_calls (not yours and not found are the same 404). The recording's `audioUrl` plays in a browser signed in to Cape as you; get_recording_audio returns the audio itself. `audioReport` is what the agent's browser last measured of the call's sound (devices, received level, jitter buffer and playout delay, network path), or null. Every view is in the access log." }),
  tool({ name: "get_call_transcript", outside: true, title: "Call transcript and summary", screen: "/calls/[id]", route: transcript, method: "GET", path: "/api/calls/[id]/transcript",
    params: callId, hints: READ,
    description: "A call's transcript in two lanes (caller and agent, sensitive details redacted before storage) and its AI summary, when the call has one. Same scope as get_call; every read is access-logged." }),
  tool({ name: "get_caller_history", outside: true, title: "Caller history", screen: "/calls/[id]/caller", route: caller, method: "GET", path: "/api/calls/[id]/caller", params: callId, hints: READ,
    description: "Every contact from the number behind a call (up to 200, newest first): the caller page. Addressed by the call, so a phone number never has to be sent. Access-logged." }),
  tool({ name: "get_recording_audio", outside: true, title: "A call's recording audio", screen: "/calls/[id]", route: audio, method: "GET", path: "/api/recordings/[segmentId]/audio", params: segment,
    file: true, hints: READ,
    description: "The audio of one recording segment of a call, as the call page's player plays it: the phone provider's original file (WAV, or MP3), attached to the result. Same scope as get_call (not yours and not found are the same 404); every fetch is in the access log." }),
  tool({ name: "get_recording_waveform", title: "A recording's waveform", screen: "/calls/[id]", route: peaks, method: "GET", path: "/api/recordings/[segmentId]/peaks", params: segment, hints: READ,
    query: z.object({ buckets: z.number().int().min(1).max(MAX_PEAK_BUCKETS).optional().describe("How many bars to draw (default 1000).") }),
    description: "The waveform the call page draws for a recording segment: per channel (caller, agent), the minimum and maximum level in each of `buckets` slices, base64 int8 pairs, and the length in ms. Same scope as get_call; access-logged." }),
];
