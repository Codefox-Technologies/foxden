import { NextResponse } from "next/server";
import { botServiceSecret, stackValue } from "@/lib/deployment";
import { LEGACY_RECORDING_ID, type Meeting, type MeetingRecording } from "@/lib/types";

/**
 * The caller must already have checked that the viewer may see this meeting (a session, or a live link).
 * `recName` is only ever built from ids we made, which is the path-traversal guard. Range passes through for
 * seeking.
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
 * Content-Length decides first, so a file over `maxBytes` is cancelled unread, never buffered. Null when it
 * cannot be reached. The caller does the authorization here too.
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

/** The one stamped on the recording, else the meeting's. The full-call audio uses this too. */
export function recordingOrigin(
  meeting: Meeting,
  rec: Pick<MeetingRecording, "id"> & Partial<Pick<MeetingRecording, "botId" | "botOrigin">>,
): string {
  return (rec.botOrigin || meeting.botOrigin || stackValue("BOT_SERVICE_URL") || "").replace(/\/$/, "");
}

/** The recording's own stamped bot wins: a rejoined meeting's earlier file lives on its bot. */
export function recordingName(
  meetingBotId: string,
  rec: Pick<MeetingRecording, "id"> & Partial<Pick<MeetingRecording, "botId">>,
): string {
  const botId = rec.botId || meetingBotId;
  return rec.id === LEGACY_RECORDING_ID ? botId : `${botId}-${rec.id}`;
}

/**
 * True only on a 2xx: an older bot-service answers 404 because it has no DELETE route, and that is not
 * "already gone".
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
 * Best effort, never blocks the delete: what is left belongs to no meeting, and lib/recording-sweep.ts removes
 * it.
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
