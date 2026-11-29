"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Mic, Square, Trash2 } from "lucide-react";
import { Button } from "@brand/react/controls";
import { Alert } from "@brand/react/Notice";
import { Field } from "@brand/react/Form";
import { Input } from "@brand/react/inputs";
import { formatDateTime } from "@codefox/shared/format";

type Phase = "idle" | "recording" | "recorded";

/** Opus in WebM where the browser has it; Safari records MP4. */
function pickMime(): string | undefined {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return undefined;
  return ["audio/webm;codecs=opus", "audio/mp4"].find((m) => MediaRecorder.isTypeSupported(m));
}

function extensionFor(mime: string): string {
  if (mime.includes("mp4")) return ".m4a";
  if (mime.includes("ogg")) return ".ogg";
  return ".webm";
}

function clock(totalSec: number): string {
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function micError(e: unknown): string {
  const name = e instanceof DOMException ? e.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Arctic can't use the microphone. Allow microphone access for this site in your browser, then try again.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return "No microphone was found on this device. Plug one in, or upload a file instead.";
  }
  if (name === "NotReadableError") return "The microphone is in use by another app. Close it and try again.";
  return "Couldn't start the microphone. Try again, or upload a file instead.";
}

/** Record audio in the browser. What it makes travels as an upload, so it hands back a File. */
export function RecordPane({ onAdd }: { onAdd: (file: File) => void }) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [clip, setClip] = useState<{ blob: Blob; url: string; mime: string } | null>(null);
  const [name, setName] = useState("");
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const chunks = useRef<Blob[]>([]);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const discarding = useRef(false);

  const release = useCallback(() => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  }, []);

  // Leaving the dialog with the microphone open would leave the browser's recording light on.
  useEffect(() => {
    return () => {
      discarding.current = true;
      if (recorder.current && recorder.current.state !== "inactive") recorder.current.stop();
      release();
    };
  }, [release]);

  useEffect(() => {
    if (!clip) return;
    return () => URL.revokeObjectURL(clip.url);
  }, [clip]);

  const start = async () => {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("This browser can't record audio. Upload a file instead.");
      return;
    }
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.current = s;
      const mime = pickMime();
      const r = new MediaRecorder(s, mime ? { mimeType: mime } : undefined);
      chunks.current = [];
      discarding.current = false;
      r.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.current.push(ev.data);
      };
      r.onstop = () => {
        release();
        if (discarding.current) return;
        const type = r.mimeType || mime || "audio/webm";
        const blob = new Blob(chunks.current, { type });
        setClip({ blob, url: URL.createObjectURL(blob), mime: type });
        setName(`Voice recording, ${formatDateTime(new Date())}`);
        setPhase("recorded");
      };
      recorder.current = r;
      r.start(1000);
      const began = Date.now();
      setElapsed(0);
      timer.current = setInterval(() => setElapsed(Math.floor((Date.now() - began) / 1000)), 250);
      setPhase("recording");
    } catch (e) {
      release();
      setError(micError(e));
    }
  };

  const stop = () => {
    if (recorder.current && recorder.current.state !== "inactive") recorder.current.stop();
  };

  const discard = () => {
    discarding.current = true;
    if (recorder.current && recorder.current.state !== "inactive") recorder.current.stop();
    release();
    setClip(null);
    setElapsed(0);
    setPhase("idle");
  };

  const add = () => {
    if (!clip) return;
    const base = name.trim() || "Voice recording";
    const file = new File([clip.blob], `${base}${extensionFor(clip.mime)}`, { type: clip.mime.split(";")[0], lastModified: Date.now() });
    onAdd(file);
    setClip(null);
    setElapsed(0);
    setPhase("idle");
  };

  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs leading-relaxed text-muted-foreground">
        Record an in-person meeting or a voice note. It is added to the list to import.
      </p>
      {error && <Alert tone="danger" live="assertive">{error}</Alert>}

      {phase === "idle" && (
        <div>
          <Button type="button" onClick={() => void start()}>
            <Mic className="h-4 w-4" aria-hidden="true" />
            Start recording
          </Button>
        </div>
      )}

      {phase === "recording" && (
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm tabular-nums text-foreground" role="timer" aria-label="Recording time">
            {clock(elapsed)}
          </span>
          <Button type="button" variant="primary" onClick={stop}>
            <Square className="h-4 w-4" aria-hidden="true" />
            Stop
          </Button>
          <Button type="button" variant="ghost" onClick={discard}>
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            Discard
          </Button>
        </div>
      )}

      {phase === "recorded" && clip && (
        <div className="flex flex-col gap-3">
          <audio controls src={clip.url} className="w-full" aria-label="Recording preview" />
          <Field label="Name">
            <Input value={name} onValueChange={setName} />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="primary" size="sm" onClick={add}>
              Add to import
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={discard}>
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              Discard
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
