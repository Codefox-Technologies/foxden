import { NextResponse } from "next/server";
import { botServiceSecret, stackValue } from "@/lib/deployment";
import { LEGACY_RECORDING_ID, type Meeting, type MeetingRecording } from "@/lib/types";

/**
 * Stream one of a meeting's screen recordings from the bot-service that ran it.
 *
 * Extracted so the session route (`/api/meetings/[id]/recording`) and the public
 * share-link route (`/api/s/[token]/recording`) share ONE proxy — the same
 * segment resolution, the same path-traversal guard (`recName` is only ever
 * built from ids we minted), the same Range passthrough for `<video>` seeking.
 *
 * Authorization is the CALLER's job: a session + tenancy check, or a live link.
 * By the time this runs, the viewer is entitled to this meeting.
 */
export async function proxyMeetingRecording(meeting: Meeting, req: Request): Promise<Response> {
  const recordings = meeting.recordings ?? [];
  if (recordings.length === 0 || !meeting.botId) {
    return NextResponse.json({ error: "No recording" }, { status: 404 });
  }

  const recParam = new URL(req.url).searchParams.get("rec");
  const rec = recParam ? recordings.find((r) => r.id === recParam) : recordings[0];
  if (!rec) return NextResponse.json({ error: "No recording" }, { status: 404 });

  const origin = recordingOrigin(meeting, rec);
  if (!origin) return NextResponse.json({ error: "Recording source unavailable" }, { status: 503 });

  const recName = recordingName(meeting.botId, rec);
  const secret = botServiceSecret();
  const range = req.headers.get("range");
  const upstream = await fetch(`${origin}/recordings/${recName}`, {
    headers: {
      ...(secret ? { "X-Bot-Secret": secret } : {}),
      ...(range ? { Range: range } : {}),
    },
    cache: "no-store",
  }).catch(() => null);

  if (!upstream || upstream.status >= 400 || !upstream.body) {
    return NextResponse.json({ error: "Recording unavailable" }, { status: 502 });
  }

  const headers = new Headers();
  for (const h of ["content-type", "content-length", "content-range", "accept-ranges"]) {
    const v = upstream.headers.get(h);
    if (v) headers.set(h, v);
  }
  const fileSuffix = rec.id === LEGACY_RECORDING_ID ? "" : `-${rec.id}`;
  headers.set("Content-Disposition", `inline; filename="meeting-${meeting.id}${fileSuffix}.mp4"`);
  return new NextResponse(upstream.body, { status: upstream.status, headers });
}

/**
 * One recording's bytes, for the MCP `download_recording` tool, but only when
 * the file is at most `maxBytes`. The bot-service always sends Content-Length,
 * so a bigger file is answered from that header and its body is cancelled
 * unread: a video is never buffered just to be left out. Null when the file
 * cannot be reached. Authorization is the caller's job, as above.
 */
export async function readRecording(
  meeting: Meeting,
  rec: MeetingRecording,
  maxBytes: number
): Promise<{ bytes: Uint8Array } | { size: number } | null> {
  const origin = recordingOrigin(meeting, rec);
  if (!origin || !meeting.botId) return null;
  const secret = botServiceSecret();
  const upstream = await fetch(`${origin}/recordings/${recordingName(meeting.botId, rec)}`, {
    headers: secret ? { "X-Bot-Secret": secret } : {},
    cache: "no-store",
  }).catch(() => null);
  if (!upstream || !upstream.ok || !upstream.body) return null;
  const length = Number(upstream.headers.get("content-length"));
  if (!Number.isFinite(length) || length <= 0 || length > maxBytes) {
    await upstream.body.cancel().catch(() => {});
    return { size: length > 0 ? length : rec.sizeBytes };
  }
  return { bytes: new Uint8Array(await upstream.arrayBuffer()) };
}

/**
 * The bot-service holding this recording: the one stamped on it, else the
 * meeting's (right for every meeting that never rejoined — see
 * `MeetingRecording.botId`). The full-call captures (ARC-165) carry the same
 * stamp, so they share this resolver: the re-transcribe queue fetches and
 * deletes through it too.
 */
export function recordingOrigin(
  meeting: Meeting,
  rec: Pick<MeetingRecording, "id"> & Partial<Pick<MeetingRecording, "botId" | "botOrigin">>,
): string {
  return (rec.botOrigin || meeting.botOrigin || stackValue("BOT_SERVICE_URL") || "").replace(/\/$/, "");
}

/** The file stem the bot-service stores a recording under. The recording's own
 * stamped bot wins (a rejoined meeting's earlier file lives on its bot); the
 * wider parameter type lets the full-call captures of ARC-165 share the same
 * stem grammar, container apart. */
export function recordingName(
  meetingBotId: string,
  rec: Pick<MeetingRecording, "id"> & Partial<Pick<MeetingRecording, "botId">>,
): string {
  const botId = rec.botId || meetingBotId;
  return rec.id === LEGACY_RECORDING_ID ? botId : `${botId}-${rec.id}`;
}

/**
 * Delete one recording file on the bot-service that holds it. True only on a
 * 2xx: an older bot-service has no DELETE route and answers 404, and reading
 * that as "already gone" would count a delete that never happened.
 */
export async function deleteRecordingFile(origin: string, stem: string): Promise<boolean> {
  const secret = botServiceSecret();
  const res = await fetch(`${origin}/recordings/${stem}`, {
    method: "DELETE",
    headers: secret ? { "X-Bot-Secret": secret } : {},
    cache: "no-store",
  }).catch(() => null);
  return !!res?.ok;
}

/**
 * Best-effort: delete a meeting's recording files (video segments and the
 * full-call audio captures alike) right after its row goes. Never blocks the
 * delete. Anything left behind (the instance was down, or has since
 * been removed) belongs to no meeting any more, and the orphan sweep
 * (`lib/recording-sweep.ts`) removes it on its next pass.
 */
export async function deleteMeetingRecordings(meeting: Meeting): Promise<void> {
  const recordings = meeting.recordings ?? [];
  const fullAudio = meeting.fullAudio ?? [];
  if (recordings.length + fullAudio.length === 0 || !meeting.botId) return;
  for (const rec of [...recordings, ...fullAudio]) {
    const origin = recordingOrigin(meeting, rec);
    if (!origin || !(await deleteRecordingFile(origin, recordingName(meeting.botId, rec)))) {
      console.warn(`[recording-delete] meeting=${meeting.id} rec=${rec.id}: left for the orphan sweep`);
    }
  }
}
