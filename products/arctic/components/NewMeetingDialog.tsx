"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { X, Video, Send, Check, ShieldAlert, AppWindow, LockKeyhole } from "lucide-react";
import { useRouter } from "next/navigation";
import { Button, IconButton } from "@brand/react/controls";
import { Segmented } from "@brand/react/Filter";
import { Dialog, DialogContent, DialogTitle } from "@brand/react/Dialog";
import { ArcticMark } from "./Logo";
import { api } from "@/lib/api";
import { normalizeMeetingUrl } from "@/lib/meeting-url";
import { showDisconnectedGoogleBotWarning } from "@/lib/meeting-connection-ui";
import { accessControlsVisible, accessLabel } from "@/lib/access-ui";
import { VISIBILITY_ORDER } from "@codefox/shared/access";
import {
  joinablePlatformsText,
  platformSupportLabel,
  type Meeting,
  type MeetingVisibility,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import { useBrand, useInstallWide, usePlayground } from "@/components/Providers";
import { TabCapturePane, useTabCaptureSupported } from "@/components/tab-capture/TabCapturePane";
import { startTabCapture } from "@/lib/tab-capture/capture";
import { SecretCapturePane, useSecretCaptureSupported, useSecretVaultOpen } from "@/components/secret/SecretCapturePane";
import { startSecretCapture } from "@/lib/secret/capture";
import { withBasePath } from "@codefox/shared/http/base-path";
import { toastError } from "@brand/react/Toaster";

/** Labels and rows come from the shared ladder, so this dialog and the share sheet cannot disagree. */
const accessOptions = (orgLabel: string): readonly { id: MeetingVisibility; label: string }[] =>
  VISIBILITY_ORDER.map((v) => ({ id: v, label: accessLabel(v, orgLabel) }));

export function NewMeetingDialog({
  onClose,
  onCreated,
  onImport,
  authConfigured,
  orgLabel,
  initialMode,
}: {
  /** Opens on the Secret tab (`/?new=encrypted`); ignored on the playground, which offers no encrypted meetings. */
  initialMode?: "secret";
  onClose: () => void;
  onCreated: (m: Meeting, simulated: boolean) => void;
  /** A meeting that was already recorded: the import dialog. Absent where imports are off. */
  onImport?: () => void;
  authConfigured: boolean;
  orgLabel: string;
}) {
  const brand = useBrand();
  const playground = usePlayground();
  const router = useRouter();
  const [mode, setMode] = useState<"bot" | "tab" | "secret">(initialMode === "secret" && !playground ? "secret" : "bot");
  const secretSupported = useSecretCaptureSupported();
  const vaultOpen = useSecretVaultOpen();
  const [mic, setMic] = useState(true);
  const tabSupported = useTabCaptureSupported();
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  // Fresh every time the dialog opens: a remembered answer is how someone shares a meeting they meant to keep
  // private.
  const [visibility, setVisibility] = useState<MeetingVisibility>("private");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [botConnected, setBotConnected] = useState<boolean | null>(null);
  // No red until the person has finished, or typed enough that it is not a partial paste.
  const [attempted, setAttempted] = useState(false);
  const urlInputRef = useRef<HTMLInputElement>(null);

  // The creator is the owner, so the only question is whether anyone else exists in the install.
  const showAccess = accessControlsVisible({ authConfigured, isOwner: true });

  const parsed = useMemo(() => normalizeMeetingUrl(url), [url]);
  const valid = Boolean(parsed.url);
  const touched = url.trim().length > 0;
  const trimmedLen = url.trim().length;
  const showInvalid = !valid && (attempted || trimmedLen >= 12);

  // The self-hosted bot is not signed in, and Workspace Meets refuse it. Silent in simulated mode. On the
  // playground only operators ask: a visitor would be refused (403).
  const installWide = useInstallWide();
  useEffect(() => {
    if (!installWide) return;
    let alive = true;
    fetch("/api/connect")
      // A member's answer is a 403 that still says whether the notetaker is signed in (app/api/connect).
      .then((r) => (r.ok || r.status === 403 ? r.json() : null))
      .then((j) => alive && setBotConnected(j && "connected" in j ? Boolean(j.connected) : null))
      .catch(() => alive && setBotConnected(null));
    return () => {
      alive = false;
    };
  }, [installWide]);

  const send = async () => {
    if (sending) return;
    if (!valid) {
      setAttempted(true);
      setError("Add a meeting link first.");
      urlInputRef.current?.focus();
      return;
    }
    setSending(true);
    setError(null);
    try {
      const { meeting, simulated } = await api.dispatchBot({
        meetingUrl: parsed.url!,
        title: title.trim() || undefined,
        // Sent only from a control the user saw; the server's unset default is right for a single-tenant install.
        visibility: showAccess ? visibility : undefined,
      });
      onCreated(meeting, simulated);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't send the bot");
      toastError("Couldn't send the bot", e);
      setSending(false);
    }
  };

  const transcribeTab = async () => {
    if (sending || !tabSupported) return;
    setSending(true);
    setError(null);
    try {
      const meeting = await startTabCapture({ title: title.trim() || undefined, visibility: showAccess ? visibility : undefined, mic });
      // Null: the browser's tab chooser was closed.
      if (meeting) onCreated(meeting, false);
      else setSending(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't start transcribing");
      setSending(false);
    }
  };

  // An encrypted meeting has no row Arctic can read, so the page opens it, not `onCreated`.
  const transcribeSecret = async () => {
    if (sending || !secretSupported || !vaultOpen) return;
    setSending(true);
    setError(null);
    try {
      const started = await startSecretCapture({ title: title.trim() || undefined, mic });
      // Null: the browser's tab chooser was closed.
      if (started) {
        onClose();
        router.push(`/encrypted?m=${started.id}`);
      } else setSending(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't start transcribing");
      setSending(false);
    }
  };

  return (
    <Dialog open onClose={onClose}>
    <DialogContent className="fx-dialog-flush">
      <div className="flex items-center justify-between border-b border-border px-4 py-3.5 sm:px-5">
        <div className="flex items-center gap-2">
          <ArcticMark size={20} />
          <DialogTitle className="font-display text-base font-semibold text-foreground">
            Add a meeting
          </DialogTitle>
        </div>
        <IconButton onClick={onClose} aria-label="Close">
          <X className="h-4 w-4" />
        </IconButton>
      </div>

      <form
        onSubmit={(e) => {
          // A form, so Enter is the browser's own submit: a key handler breaks IME composition and autocomplete.
          e.preventDefault();
          void (mode === "secret" ? transcribeSecret() : mode === "tab" ? transcribeTab() : send());
        }}
        className="contents"
      >
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5">
        {!playground && (
          <Segmented
            className="mb-4"
            label="How to transcribe it"
            options={[
              { value: "bot", label: "Send the notetaker" },
              { value: "tab", label: "Transcribe a tab" },
              { value: "secret", label: "Encrypted" },
            ]}
            value={mode}
            onValueChange={(v) => {
              setMode(v === "tab" ? "tab" : v === "secret" ? "secret" : "bot");
              setError(null);
            }}
          />
        )}
        {mode === "secret" ? (
          <SecretCapturePane mic={mic} onMicChange={setMic} />
        ) : mode === "tab" ? (
          <TabCapturePane mic={mic} onMicChange={setMic} />
        ) : (
          <>
        <label htmlFor="new-meeting-url" className="mb-1 block text-xs font-medium text-muted">
          Meeting link
        </label>
        <div className="relative">
          <Video className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            id="new-meeting-url"
            ref={urlInputRef}
            autoFocus
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              if (error) setError(null);
            }}
            onBlur={() => {
              if (touched) setAttempted(true);
            }}
            placeholder="Meeting link or Meet code"
            className={cn(
              "h-9 w-full rounded-md border bg-surface-2 pl-9 pr-3 text-sm text-foreground outline-none focus:ring-2 focus:ring-focus-ring",
              showInvalid
                ? "border-danger/50 focus:border-danger"
                : "border-border focus:border-border-strong"
            )}
          />
        </div>
        {touched && valid && parsed.platform !== "unknown" ? (
          <p className="mt-1.5 flex items-center gap-1.5 text-xs leading-relaxed text-accent">
            <Check className="h-3.5 w-3.5 shrink-0" />
            <span className="shrink-0 whitespace-nowrap text-foreground/80">{platformSupportLabel(parsed.platform)}</span>
            <span className="truncate text-muted-foreground">{parsed.url}</span>
          </p>
        ) : touched && valid ? (
          <p className="mt-1.5 truncate text-xs leading-relaxed text-muted-foreground">
            We&apos;ll try to join <span className="text-foreground/80">{parsed.url}</span>.
          </p>
        ) : showInvalid && parsed.error ? (
          <p className="mt-1.5 text-xs leading-relaxed text-danger">{parsed.error}</p>
        ) : (
          <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
            {joinablePlatformsText()}: a link or a Meet code. The bot joins as{" "}
            <span className="text-foreground/80">{brand.botName}</span>.
          </p>
        )}

        {showDisconnectedGoogleBotWarning(parsed.platform, botConnected) && (
          <div className="mt-2.5 flex items-start gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-xs">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
            <span className="text-muted-foreground">
              <span className="font-medium text-foreground">The bot isn&apos;t signed in.</span> It
              can&apos;t join Workspace meetings until you{" "}
              <a
                href={withBasePath("/settings/notetaker")}
                className="font-medium text-foreground underline decoration-warning/60 underline-offset-2 hover:decoration-warning"
              >
                connect its Google account
              </a>
              .
            </span>
          </div>
        )}
          </>
        )}

        <label htmlFor="new-meeting-title-input" className="mb-1 mt-4 block text-xs font-medium text-muted">
          Title <span className="text-muted-foreground">(optional)</span>
        </label>
        <input
          id="new-meeting-title-input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Weekly sync"
          className="h-9 w-full rounded-md border border-border bg-surface-2 px-3 text-sm text-foreground outline-none focus:border-border-strong focus:ring-2 focus:ring-focus-ring"
        />

        {showAccess && mode !== "secret" && (
          <PillGroup
            label="Who can see this"
            options={accessOptions(orgLabel)}
            value={visibility}
            onChange={setVisibility}
          />
        )}

        {error && (
          <p className="mt-3 rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
            {error}
          </p>
        )}
      </div>

      <div className="flex flex-wrap justify-end gap-2 border-t border-border px-4 py-3 sm:px-5">
        {onImport && (
          <Button variant="ghost" size="sm" type="button" className="mr-auto" onClick={onImport}>
            Import a recording
          </Button>
        )}
        <Button variant="ghost" size="sm" type="button" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" size="sm" type="submit" loading={sending} loadingLabel="Starting…" disabled={(mode === "tab" && !tabSupported) || (mode === "secret" && (!secretSupported || !vaultOpen))}>
          {mode === "secret" ? <LockKeyhole className="h-4 w-4" /> : mode === "tab" ? <AppWindow className="h-4 w-4" /> : <Send className="h-4 w-4" />}
          {mode === "tab" || mode === "secret" ? "Choose the meeting tab" : "Start recording"}
        </Button>
      </div>
      </form>
    </DialogContent>
    </Dialog>
  );
}

/**
 * A WAI-ARIA radiogroup: focus follows selection. Selection is the pill's border and fill, never the focus
 * ring.
 */
export function PillGroup<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
}) {
  const pillRefs = useRef<Partial<Record<T, HTMLButtonElement | null>>>({});
  const cycle = (dir: 1 | -1) => {
    const idx = options.findIndex((o) => o.id === value);
    const next = options[(idx + dir + options.length) % options.length];
    onChange(next.id);
    requestAnimationFrame(() => pillRefs.current[next.id]?.focus());
  };

  return (
    <fieldset
      role="radiogroup"
      aria-label={label}
      onKeyDown={(e) => {
        if (e.key === "ArrowRight" || e.key === "ArrowDown") {
          e.preventDefault();
          cycle(1);
        } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
          e.preventDefault();
          cycle(-1);
        }
      }}
      className="border-0 p-0"
    >
      <legend className="mb-1.5 mt-4 block text-xs font-medium text-muted">{label}</legend>
      <div className="grid grid-cols-2 gap-1.5">
        {options.map((o) => (
          <button
            key={o.id}
            ref={(el) => {
              pillRefs.current[o.id] = el;
            }}
            type="button"
            role="radio"
            aria-checked={value === o.id}
            tabIndex={value === o.id ? 0 : -1}
            onClick={() => onChange(o.id)}
            className={cn(
              "fx-press min-w-0 rounded-md border px-2 py-1.5 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-focus-ring sm:px-3",
              value === o.id
                ? "border-accent bg-accent-soft text-accent-ink"
                : "border-border text-muted hover:bg-surface-2"
            )}
          >
            {o.label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}
