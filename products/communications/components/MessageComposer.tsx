"use client";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { Send, LockKeyhole, Paperclip, X } from "lucide-react";
import { useMentions, type MentionCandidate } from "./Mentions";
import {
  SUBMIT_CHORD_ARIA,
  SubmitChordHint,
  useChordFormSubmit,
} from "@/packages/brand/react/submit-chord";
import { api, errorMessage } from "@/lib/client/api";
import { toastError } from "@/packages/brand/react/Toaster";
import { prefillToApply, type EmbedAsk } from "@/lib/client/embed";
import { safeSession } from "@/packages/brand/react/storage";
import type { AiRunView } from "@/lib/client/types";
import { ATTACHMENT_MAX_BYTES, ATTACHMENTS_MAX_PER_MESSAGE, attachmentTypeSchema } from "@/lib/attachments/limits";
import { AppAction } from "@/packages/brand/react/OtherApp";
type Draft = {
  body: string;
  requestId?: string;
  expectedVersion?: number;
  aiRunId?: string;
};
function read(key: string): Draft {
  try {
    return JSON.parse(safeSession.get(key) ?? '{"body":""}') as Draft;
  } catch {
    return { body: "" };
  }
}
// getRandomValues also works on the private HTTP preview (randomUUID requires HTTPS).
export function draftRequestId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 15) | 64;
  bytes[8] = (bytes[8]! & 63) | 128;
  const hex = [...bytes]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
// The visitor's own words for the composer, from the inbox's widget settings; staff surfaces keep their strings.
type ComposerCopy = { label: string; placeholder: string; footer: string; sending: string; send: string; retry: string; failedSuffix: string };
export function MessageComposer({
  draftKey,
  audience,
  version,
  send,
  disabled = false,
  assistance,
  userId,
  copy,
  prefill,
  onPrefillApplied,
  mentions = [],
  callHref,
  reachesNobody = false,
  byEmail = false,
}: {
  // "Call with Cape": Cape's hand-off window for this conversation's number (staff, a WhatsApp conversation, and
  // only while this instance knows a Cape). Absent or null: no button.
  callHref?: string | null;
  // Nothing delivers a reply in this conversation (`ConversationDetail.replyReachesNobody`): the foot says so.
  reachesNobody?: boolean;
  /** The reply leaves as an email (an email conversation). */
  byEmail?: boolean;
  // Who "@" can tag here; empty (the visitor widget) turns tagging off.
  mentions?: MentionCandidate[];
  draftKey: string;
  userId?: string;
  // `trigger` is the footer slot beside Send, where an assistance action portals its button.
  assistance?: (
    useDraft: (run: AiRunView) => Promise<void>,
    trigger: HTMLElement | null,
  ) => ReactNode;
  audience: "outgoing" | "note" | "visitor";
  version?: number;
  disabled?: boolean;
  copy?: ComposerCopy;
  prefill?: EmbedAsk | null;
  onPrefillApplied?: () => void;
  send: (
    draft: Required<Pick<Draft, "body" | "requestId">> &
      Pick<Draft, "expectedVersion" | "aiRunId"> & {
        attachments?: { contentType: string; contentBase64: string }[];
      },
  ) => Promise<void>;
}) {
  const [draft, setDraft] = useState<Draft>(() => read(draftKey));
  const [busy, setBusy] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState("");
  // An image refused at attach time: nothing was sent, so it is said without the failed-send suffix.
  const [attachError, setAttachError] = useState("");
  const [replacement, setReplacement] = useState<AiRunView>();
  // Local only — never persisted to sessionStorage with the rest of the draft.
  // A pasted image survives a failed send (so retry resends it) but not a
  // page reload, the same tradeoff the suite's bug-report dialog makes.
  const [pendingImages, setPendingImages] = useState<{ id: string; file: File; previewUrl: string }[]>([]);
  const pendingImagesRef = useRef(pendingImages);
  pendingImagesRef.current = pendingImages;
  const fileInput = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const field = useRef<HTMLTextAreaElement>(null);
  const [trigger, setTrigger] = useState<HTMLElement | null>(null);
  const mention = useMentions({
    field,
    value: draft.body,
    setValue: (body) =>
      persist({ body, ...(draft.aiRunId ? { aiRunId: draft.aiRunId } : {}) }),
    candidates: mentions,
  });
  // The visitor field grows with its text up to the CSS max-height, then scrolls.
  useLayoutEffect(() => {
    const element = field.current;
    if (audience !== "visitor" || !element) return;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight}px`;
  }, [audience, draft.body]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const image of pendingImagesRef.current) URL.revokeObjectURL(image.previewUrl);
    };
  }, []);
  // A prefill applies only onto an empty draft with no send in flight, so the visitor's own text or a
  // retained requestId (a failed send awaiting retry) is kept. The caller clears it either way, or a remount
  // would raise it again.
  const appliedPrefill = useRef(0);
  useEffect(() => {
    if (!prefill || prefill.n === appliedPrefill.current) return;
    const text = prefillToApply(prefill, appliedPrefill.current, read(draftKey));
    appliedPrefill.current = prefill.n;
    onPrefillApplied?.();
    if (text === null) return;
    persist({ ...read(draftKey), body: text });
    field.current?.focus();
    // read(draftKey) is the current draft; the ask's number is the guard against applying twice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill, onPrefillApplied]);
  async function useDraft(run: AiRunView, replace = false) {
    if (audience !== "outgoing" || busy || applying || disabled) return;
    if (
      draft.body.trim() &&
      (draft.aiRunId !== run.id || draft.body !== run.body) &&
      !replace
    ) {
      setReplacement(run);
      return;
    }
    setApplying(true);
    try {
      const fresh = await api<AiRunView>(`/ai-runs/${run.id}`, {
        headers: { "X-Communications-User": userId! },
      });
      if (!mounted.current) return;
      if (!fresh.usable || !fresh.body)
        throw new Error(
          "This suggestion is stale. Request a new draft. Your existing text is unchanged.",
        );
      persist({ body: fresh.body, aiRunId: fresh.id });
      setReplacement(undefined);
      setError("");
    } finally {
      if (mounted.current) setApplying(false);
    }
  }
  const canSubmit = !busy && !applying && !disabled && !!draft.body.trim();
  // Cmd/Ctrl+Enter anywhere in the form goes through requestSubmit(), so it runs submit() exactly as the button does.
  const onChordKeyDown = useChordFormSubmit(canSubmit);
  const note = audience === "note";
  const words = audience === "visitor" ? copy : undefined;
  const noun = note ? "note" : audience === "visitor" ? "message" : "reply";
  const label = note
    ? "Internal note"
    : audience === "visitor"
      ? (words?.label ?? "Message")
      : "Reply";
  // A write the browser refuses lands in memory instead; it never blocks typing or sending.
  function persist(next: Draft) {
    safeSession.set(draftKey, JSON.stringify(next));
    setDraft(next);
  }
  function addImages(files: File[]) {
    const room = ATTACHMENTS_MAX_PER_MESSAGE - pendingImages.length;
    const accepted: { id: string; file: File; previewUrl: string }[] = [];
    let rejected = files.length > room;
    for (const file of files.slice(0, Math.max(room, 0))) {
      if (!attachmentTypeSchema.safeParse(file.type).success || file.size > ATTACHMENT_MAX_BYTES) {
        rejected = true;
        continue;
      }
      accepted.push({ id: crypto.randomUUID(), file, previewUrl: URL.createObjectURL(file) });
    }
    setAttachError(
      rejected
        ? `Only PNG, JPEG, GIF or WEBP images under ${Math.floor(ATTACHMENT_MAX_BYTES / (1024 * 1024))} MB can be attached, up to ${ATTACHMENTS_MAX_PER_MESSAGE} per message.`
        : "",
    );
    if (accepted.length) setPendingImages((current) => [...current, ...accepted]);
  }
  function removeImage(id: string) {
    setPendingImages((current) => {
      const target = current.find((image) => image.id === id);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return current.filter((image) => image.id !== id);
    });
  }
  function fileToBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result as string;
        resolve(result.slice(result.indexOf(",") + 1));
      };
      reader.onerror = () => reject(reader.error ?? new Error("read failed"));
      reader.readAsDataURL(file);
    });
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || applying || disabled || !draft.body.trim()) return;
    const draftIntent = {
      ...draft,
      body: draft.body.trim(),
      requestId: draft.requestId ?? draftRequestId(),
      expectedVersion: draft.requestId ? draft.expectedVersion : version,
    };
    // Only the text draft is persisted — images are re-read from live state on
    // every attempt, retry included, never written to sessionStorage.
    persist(draftIntent);
    setBusy(true);
    setError("");
    try {
      const attachments = pendingImages.length
        ? await Promise.all(pendingImages.map(async (image) => ({ contentType: image.file.type, contentBase64: await fileToBase64(image.file) })))
        : undefined;
      await send({ ...draftIntent, attachments });
      // Completion belongs only to the originating intent, even after a switch/remount.
      if (read(draftKey).requestId === draftIntent.requestId)
        safeSession.remove(draftKey);
      setDraft((current) =>
        current.requestId === draftIntent.requestId ? { body: "" } : current,
      );
      setPendingImages((current) => {
        for (const image of current) URL.revokeObjectURL(image.previewUrl);
        return [];
      });
      setAttachError("");
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {assistance?.(useDraft, trigger)}
      {replacement && (
        <div
          className="ai-replace"
          role="region"
          aria-label="Replace existing reply"
        >
          <p>
            Your reply already contains text. Replace it with the reviewed
            suggestion?
          </p>
          <div className="ai-actions">
            <button
              type="button"
              className="fx-btn"
              onClick={() => setReplacement(undefined)}
            >
              Keep my reply
            </button>
            <button
              type="button"
              className="fx-btn"
              disabled={busy || applying || disabled}
              onClick={async () => {
                try {
                  await useDraft(replacement, true);
                } catch (error) {
                  // A button above the form, not a refusal of what is in it: the composer keeps its text.
                  toastError("The draft was not used.", error);
                }
              }}
            >
              Replace my reply
            </button>
          </div>
        </div>
      )}
      <form
        onSubmit={submit}
        onKeyDown={onChordKeyDown}
        className={`composer ${note ? "composer-note" : ""}${audience === "visitor" ? " composer-visitor" : ""}`}
      >
        {mention.menu}
        <label className="sr-only" htmlFor={`draft-${audience}`}>
          {label}
        </label>
        <textarea
          id={`draft-${audience}`}
          ref={field}
          className="fx-input"
          maxLength={10000}
          rows={audience === "visitor" ? 1 : 3}
          value={draft.body}
          disabled={busy || applying}
          {...mention.input}
          onKeyDown={(event) => {
            if (mention.onKeyDown(event)) return;
            if (audience !== "visitor") return;
            if (event.key !== "Enter" || event.shiftKey) return;
            event.preventDefault();
            if (canSubmit) event.currentTarget.form?.requestSubmit();
          }}
          onPaste={(event) => {
            const files = Array.from(event.clipboardData?.items ?? [])
              .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
              .map((item) => item.getAsFile())
              .filter((file): file is File => file !== null);
            if (files.length === 0) return;
            event.preventDefault();
            addImages(files);
          }}
          placeholder={
            note
              ? "Add context for your team…"
              : audience === "visitor"
                ? (words?.placeholder ?? "Write your message…")
                : "Write a reply…"
          }
          onChange={(event) => {
            setError("");
            mention.track();
            persist({
              body: event.target.value,
              ...(draft.aiRunId ? { aiRunId: draft.aiRunId } : {}),
            });
          }}
        />
        {pendingImages.length > 0 && (
          <div className="composer-attachments">
            {pendingImages.map((image) => (
              <div className="composer-attachment" key={image.id}>
                <img src={image.previewUrl} alt="" />
                <button
                  type="button"
                  className="composer-attachment-remove"
                  onClick={() => removeImage(image.id)}
                  disabled={busy}
                  aria-label="Remove attachment"
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
        {draft.aiRunId && (
          <div className="ai-provenance">
            <p>
              Based on a reviewed suggestion · sources and conversation are
              checked again when you send.
            </p>
            <button
              type="button"
              className="fx-btn fx-btn-ghost"
              disabled={busy || applying || disabled}
              onClick={() => {
                persist({ body: "" });
                setReplacement(undefined);
                setError("");
              }}
            >
              Discard reviewed reply
            </button>
          </div>
        )}
        {attachError && (
          <p className="error" role="alert">
            {attachError}
          </p>
        )}
        {error && (
          <p className="error" role="alert">
            {error} {words?.failedSuffix ?? "Your text is saved. Retry, or edit to start a new send."}
          </p>
        )}
        <div className="composer-foot">
          <span>
            {note ? (
              <>
                <LockKeyhole size={14} /> Only visible to your team
              </>
            ) : audience === "visitor" ? (
              (words?.footer ?? "Your message goes to the team.")
            ) : reachesNobody ? (
              "No email address, so a reply reaches nobody"
            ) : (
              byEmail ? "Goes to them as an email" : "Visible to the visitor"
            )}
          </span>
          <div className="composer-actions">
            {callHref && (
              // One named window, as Fennec's call button opens: a second press reuses it.
              <AppAction app="cape" variant="ghost" href={callHref} target="cape-dial">
                Call from Phone
              </AppAction>
            )}
            {/* Every audience attaches the same images: the visitor, a reply, and a note (which stays private). */}
            <input
              ref={fileInput}
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              multiple
              hidden
              onChange={(event) => {
                if (event.target.files) addImages([...event.target.files]);
                event.target.value = "";
              }}
            />
            <button
              type="button"
              className="fx-btn fx-btn-ghost fx-btn-icon"
              disabled={busy || applying || pendingImages.length >= ATTACHMENTS_MAX_PER_MESSAGE}
              onClick={() => fileInput.current?.click()}
              aria-label="Attach an image"
            >
              <Paperclip size={15} />
            </button>
            {assistance && <span ref={setTrigger} className="composer-slot" />}
            <button
              className={`fx-btn fx-btn-primary${audience === "visitor" ? " composer-send" : ""}`}
              disabled={busy || applying || disabled || !draft.body.trim()}
              aria-keyshortcuts={audience === "visitor" ? "Enter" : SUBMIT_CHORD_ARIA}
              aria-busy={busy || undefined}
            >
              <span className={audience === "visitor" ? "sr-only" : undefined}>
              {applying
                ? "Checking suggestion…"
                : busy
                  ? (words?.sending ?? "Sending…")
                  : draft.requestId
                    ? (words?.retry ?? `Retry ${noun}`)
                    : note
                      ? "Add note"
                      : (words?.send ?? `Send ${noun}`)}
              </span>
              <Send size={15} aria-hidden="true" />
              {!busy && !applying && audience !== "visitor" && (
                <SubmitChordHint className="fx-kbd" />
              )}
            </button>
          </div>
        </div>
      </form>
    </>
  );
}
