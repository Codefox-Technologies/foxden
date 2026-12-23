"use client";
import { copyText } from "@brand/react/copy";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Copy, Lock, Trash2 } from "lucide-react";
import { Button, Chip } from "@brand/react/controls";
import { Input, Textarea } from "@brand/react/inputs";
import { Field } from "@brand/react/Form";
import { Alert } from "@brand/react/Notice";
import { useConfirm } from "@brand/react/Dialog";
import { toast } from "@brand/react/Toaster";
import { formatDateTime } from "@codefox/shared/format";
import { deleteSecretMeeting, readSecretMeeting, saveSecretMeeting } from "@/lib/secret/client";
import { useSecretCapture, useSecretLiveLines } from "@/lib/secret/capture";
import type { SecretBody, SecretHead, SecretLine } from "@/lib/secret/contract";
import { formatClock, formatTimecode } from "@/lib/utils";

const SAVE_DELAY_MS = 1500;
const SPEAKER: Record<SecretLine["speaker"], string> = { you: "You", others: "Others" };

const asText = (lines: SecretLine[]) => lines.map((l) => `[${formatTimecode(l.start)}] ${SPEAKER[l.speaker]}: ${l.text}`).join("\n");

/** Opened and sealed in this browser. */
export function SecretMeetingView({ id }: { id: string }) {
  const router = useRouter();
  const confirm = useConfirm();
  const capture = useSecretCapture();
  const liveHere = capture.phase !== "idle" && capture.meetingId === id;
  const liveLines = useSecretLiveLines(id);

  const [head, setHead] = useState<SecretHead | null>(null);
  const [body, setBody] = useState<SecretBody | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [save, setSave] = useState<"idle" | "pending" | "saving" | "saved" | "failed">("idle");
  // For the timer: it must seal what is on screen when it fires.
  const latest = useRef<{ head: SecretHead; body: SecretBody } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(() => {
    let alive = true;
    readSecretMeeting(id)
      .then((m) => {
        if (!alive) return;
        setHead(m.head);
        setBody(m.body);
        latest.current = { head: m.head, body: m.body };
        setError(null);
      })
      .catch((e) => alive && setError(e instanceof Error ? e.message : "Couldn't open this meeting."));
    return () => {
      alive = false;
    };
  }, [id]);

  // Again when this tab's capture ends, because it saved the final words.
  useEffect(() => (liveHere ? undefined : load()), [load, liveHere]);

  const flush = useCallback(async () => {
    timer.current = null;
    const cur = latest.current;
    if (!cur) return;
    setSave("saving");
    try {
      await saveSecretMeeting(id, cur.head, cur.body);
      setSave("saved");
    } catch {
      setSave("failed");
    }
  }, [id]);

  const edit = (next: { head?: SecretHead; body?: SecretBody }) => {
    if (!head || !body) return;
    // An edit settles a capture that never finished (its tab closed).
    const h = { ...(next.head ?? head), state: "done" as const };
    const b = next.body ?? body;
    setHead(h);
    setBody(b);
    latest.current = { head: h, body: b };
    setSave("pending");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), SAVE_DELAY_MS);
  };

  // Leaving the page with an edit waiting saves it now.
  useEffect(
    () => () => {
      if (timer.current) {
        clearTimeout(timer.current);
        const cur = latest.current;
        if (cur) void saveSecretMeeting(id, cur.head, cur.body, { keepalive: true }).catch(() => {});
      }
    },
    [id],
  );

  if (error) {
    return (
      <>
        <BackLink />
        <Alert tone="danger" title="Couldn't open this meeting">
          {error}
        </Alert>
      </>
    );
  }
  if (!head || !body) {
    return (
      <>
        <BackLink />
        <p className="text-sm text-muted-foreground">Opening the meeting…</p>
      </>
    );
  }

  // Only this tab's own capture locks the page. A head that says `live` from elsewhere is a capture whose tab
  // closed (or, rarely, runs in another tab): it can be edited, which settles it.
  const live = liveHere;
  const unfinished = !liveHere && head.state === "live";
  const lines = liveHere ? liveLines : body.lines;
  const duration = liveHere ? capture.elapsedSec : head.durationSec;

  const copy = async () => {
    if (await copyText(asText(lines))) toast("Transcript copied", { tone: "success" });
    else toast("Couldn't copy the transcript", { tone: "danger" });
  };

  const remove = async () => {
    const ok = await confirm({
      title: "Delete for good?",
      message: "It can't be recovered. Not by you, and not by the people who run the server.",
      confirmLabel: "Delete",
    });
    if (!ok) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    try {
      await deleteSecretMeeting(id);
      router.push("/encrypted");
    } catch (e) {
      toast("Couldn't delete it", { tone: "danger", description: e instanceof Error ? e.message : undefined });
    }
  };

  return (
    <>
      <BackLink />
      <div className="flex flex-wrap items-center gap-2">
        <Chip tone="quiet" icon={<Lock aria-hidden="true" />}>
          Encrypted on this device
        </Chip>
        {live && <Chip tone="accent">Live</Chip>}
        <span className="text-xs text-muted-foreground">{formatDateTime(head.startedAt)}</span>
        <span className="text-xs tabular-nums text-muted-foreground">{formatClock(duration)}</span>
        <span className="ml-auto text-xs text-muted-foreground" role="status">
          {save === "pending" || save === "saving" ? "Saving…" : save === "saved" ? "Saved" : save === "failed" ? "Couldn't save. Keep this page open." : ""}
        </span>
      </div>

      {live && (
        <Alert size="sm" tone="info" live="off">
          This meeting is being written now. Title and notes unlock when you stop.
        </Alert>
      )}
      {unfinished && (
        <Alert size="sm" tone="warning" live="off">
          This capture didn&apos;t finish, so it ends with the last words saved. If it is still running in another tab,
          stop it there before you edit here.
        </Alert>
      )}

      <Field label="Title">
        <Input
          value={head.title}
          readOnly={live}
          placeholder="Untitled meeting"
          onChange={(e) => edit({ head: { ...head, title: e.target.value } })}
        />
      </Field>

      <section aria-label="Transcript" className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-foreground">Transcript</h2>
          <Button size="sm" variant="ghost" disabled={lines.length === 0} onClick={() => void copy()}>
            <Copy aria-hidden="true" /> Copy
          </Button>
        </div>
        {lines.length === 0 ? (
          <p className="text-sm text-muted-foreground">{live ? "Waiting for the first words…" : "Nothing was said, or nothing was heard."}</p>
        ) : (
          <ol className="flex flex-col gap-2">
            {lines.map((l) => (
              <li key={l.id} className="grid grid-cols-[3.5rem_4rem_1fr] items-baseline gap-x-2 text-sm leading-relaxed">
                <span className="tabular-nums text-xs text-muted-foreground">{formatTimecode(l.start)}</span>
                <span className="text-xs font-medium text-muted">{SPEAKER[l.speaker]}</span>
                <span className="text-foreground">{l.text}</span>
              </li>
            ))}
          </ol>
        )}
      </section>

      <Field label="Notes" hint="Sealed with the rest. Only you can read them.">
        <Textarea
          value={body.notes}
          readOnly={live}
          rows={5}
          autoGrow
          onChange={(e) => edit({ body: { ...body, notes: e.target.value } })}
        />
      </Field>

      <div>
        <Button variant="danger" size="sm" disabled={liveHere} onClick={() => void remove()}>
          <Trash2 aria-hidden="true" /> Delete
        </Button>
        {liveHere && <span className="ml-3 text-xs text-muted-foreground">Stop the capture first.</span>}
      </div>
    </>
  );
}

function BackLink() {
  return (
    <Link href="/encrypted" className="inline-flex w-fit items-center gap-1.5 text-sm text-muted hover:text-foreground">
      <ArrowLeft className="h-4 w-4" /> Back to encrypted meetings
    </Link>
  );
}
