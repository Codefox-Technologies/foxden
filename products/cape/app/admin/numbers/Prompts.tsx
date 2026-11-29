"use client";
import { useState } from "react";
import { ApiError, errorMessage, Field, toastFailure } from "../ui";
import { PROMPT_TEXT_MAX, SLOT_LABELS, slotsForTemplate, UPLOAD_MAX_BYTES, type PromptSlot } from "@/lib/prompts/slots";
import { aiErrorCopy, VOICE_UNAVAILABLE_COPY, type VoiceAvailability } from "@/lib/ai/tts/voices";
import { Alert } from "@/packages/brand/react/Notice";
import { toast } from "@/packages/brand/react/Toaster";
import styles from "./Prompts.module.css";

/**
 * 0078: what callers hear on a number, slot by slot — each slot picks a prompt from the tenant's library or makes one
 * inline. A prompt is shared: editing its words, source or voice here changes it on every number that plays it, so
 * those edits save on their own button, beside the prompt; which prompt a slot plays saves with the number.
 */
type Source = "carrier" | "ai" | "upload";
export type LibraryPrompt = {
  id: string; name: string; text: string; source: Source; voice: string | null; hears: Source;
  ai: { ready: boolean; error: string | null; previewUrl: string | null };
  upload: { ready: boolean; previewUrl: string | null; durationMs: number | null };
  usedBy: number;
};
export type Library = { prompts: LibraryPrompt[]; voice: VoiceAvailability; voices: readonly { id: string; label: string }[] };
type Template = "straight-to-queue" | "open-closed" | "menu";

const NEW = "__new";

/** Prompt edits may wait on the voice service (a few seconds a sentence), so they get longer than `request`'s 10 s. */
async function send<T>(url: string, method: string, body: BodyInit | object, raw = false): Promise<T> {
  const response = await fetch(url, { method, credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(90_000),
    ...(raw ? { body: body as BodyInit, headers: { "content-type": "application/octet-stream" } } : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }) });
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) throw new ApiError(response.ok ? 502 : response.status, data?.code, data?.issues, data ?? {});
  return data;
}

const UPLOAD_WORDS: Record<string, string> = {
  audio_too_large: "That file is over 5 MB. Upload a shorter or smaller recording.",
  audio_too_long: "That recording is over 60 seconds. Upload one of a minute or less.",
  audio_empty: "That file has no audio in it.",
  audio_not_wav_or_mp3: "Upload a WAV or MP3 file. Save it as a 16-bit mono WAV at 8 or 16 kHz, or an MP3.",
  audio_format_unsupported: "Not every phone carrier plays that kind of file. Save it as a 16-bit mono WAV at 8 or 16 kHz, or an MP3.",
  audio_unreadable: "That WAV file could not be read. Save it again as a 16-bit mono WAV at 8 or 16 kHz, or an MP3.",
};
const failure = (error: unknown) => error instanceof ApiError && error.code && UPLOAD_WORDS[error.code] ? UPLOAD_WORDS[error.code]
  : error instanceof ApiError && error.code && error.code in VOICE_UNAVAILABLE_COPY ? VOICE_UNAVAILABLE_COPY[error.code as keyof typeof VOICE_UNAVAILABLE_COPY]
  : errorMessage(error);
const seconds = (ms: number | null) => ms === null ? "" : ` (${Math.floor(ms / 60000)}:${String(Math.round(ms / 1000) % 60).padStart(2, "0")})`;

function hearsLine(p: LibraryPrompt, voices: Library["voices"]): string {
  if (p.hears === "ai") return `Callers hear the AI voice ${voices.find(v => v.id === p.voice)?.label.split(" ")[0] ?? ""} read these words.`;
  if (p.hears === "upload") return `Callers hear your recording${seconds(p.upload.durationMs)}.`;
  if (p.source === "ai") return `Callers hear the carrier voice for now. ${aiErrorCopy(p.ai.error ?? "failed")}`;
  if (p.source === "upload") return "Callers hear the carrier voice until a recording is uploaded.";
  return "Callers hear the carrier voice read these words.";
}

export function CallerPrompts({ template, value, onChange, library, onLibrary }: {
  template: Template; value: Partial<Record<PromptSlot, string>>; onChange: (next: Partial<Record<PromptSlot, string>>) => void;
  library: Library; onLibrary: (update: (current: Library) => Library) => void;
}) {
  return <div className={styles.slots} role="group" aria-label="What callers hear">
    <h3 className={styles.title}>What callers hear</h3>
    <p className={styles.note}>Each prompt keeps its words: if its AI voice or recording is ever missing, the carrier reads the words instead, so callers never hear silence.</p>
    {!library.voice.available && <Alert tone="warning" live="off">{VOICE_UNAVAILABLE_COPY[library.voice.reason]}</Alert>}
    {slotsForTemplate(template).map(slot => <Slot key={slot} slot={slot} promptId={value[slot] ?? ""} library={library} onLibrary={onLibrary}
      onPick={id => onChange({ ...value, [slot]: id || undefined })} />)}
  </div>;
}

function Slot({ slot, promptId, library, onLibrary, onPick }: { slot: PromptSlot; promptId: string; library: Library;
  onLibrary: (update: (current: Library) => Library) => void; onPick: (id: string) => void }) {
  const [creating, setCreating] = useState(false);
  const prompt = library.prompts.find(p => p.id === promptId) ?? null;
  const own = slot === "menu" || slot === "welcome";
  return <div className={styles.slot}>
    <Field name={`prompts.${slot}`} label={SLOT_LABELS[slot].label} hint={SLOT_LABELS[slot].hint} width="medium">{props =>
      <select {...props} className="fx-select" value={creating ? NEW : promptId} onChange={e => {
        if (e.target.value === NEW) { setCreating(true); return; }
        setCreating(false); onPick(e.target.value);
      }}>
        <option value="">{own ? "This number’s own words (above)" : "Cape’s default wording"}</option>
        {library.prompts.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        <option value={NEW}>New prompt…</option>
      </select>}</Field>
    {creating ? <PromptEditor key="new" slot={slot} prompt={null} library={library} onSaved={saved => {
      onLibrary(current => ({ ...current, prompts: [...current.prompts, saved].sort((a, b) => a.name.localeCompare(b.name)) }));
      setCreating(false); onPick(saved.id);
    }} onCancel={() => setCreating(false)} />
      : prompt && <PromptEditor key={prompt.id} slot={slot} prompt={prompt} library={library}
        onSaved={saved => onLibrary(current => ({ ...current, prompts: current.prompts.map(p => p.id === saved.id ? saved : p) }))} />}
  </div>;
}

function PromptEditor({ slot, prompt, library, onSaved, onCancel }: { slot: PromptSlot; prompt: LibraryPrompt | null; library: Library;
  onSaved: (prompt: LibraryPrompt) => void; onCancel?: () => void }) {
  const [name, setName] = useState(prompt?.name ?? SLOT_LABELS[slot].label);
  const [text, setText] = useState(prompt?.text ?? "");
  const [source, setSource] = useState<Source>(prompt?.source ?? "carrier");
  const [voice, setVoice] = useState(prompt?.voice ?? library.voices[0]?.id ?? "");
  const [busy, setBusy] = useState<"" | "save" | "preview" | "upload">("");
  const [error, setError] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const ai = library.voice;
  // Codefox Admin's voices for the model it routes Cape's speech to; a saved voice it no longer offers stays shown, said so.
  const voices = prompt?.voice && !library.voices.some(v => v.id === prompt.voice)
    ? [...library.voices, { id: prompt.voice, label: `${prompt.voice} (no longer offered)` }] : library.voices;
  const dirty = !prompt || name !== prompt.name || text !== prompt.text || source !== prompt.source || (source === "ai" && voice !== prompt.voice);
  const id = prompt?.id;
  const run = async (what: "save" | "preview" | "upload", work: () => Promise<void>, failed = (e: unknown) => setError(failure(e))) => {
    setBusy(what); setError(null);
    try { await work(); } catch (e) { failed(e); } finally { setBusy(""); }
  };
  const save = () => run("save", async () => {
    const body = { name: name.trim(), text: text.trim(), source, ...(source === "ai" ? { voice } : {}) };
    const result = id ? await send<{ prompt: LibraryPrompt }>(`/api/admin/prompts/${encodeURIComponent(id)}`, "PATCH", body)
      : await send<{ prompt: LibraryPrompt }>("/api/admin/prompts", "POST", body);
    toast(id ? `Prompt “${result.prompt.name}” saved` : `Prompt “${result.prompt.name}” created`, { tone: "success",
      ...(result.prompt.usedBy > 1 ? { description: `It changes on all ${result.prompt.usedBy} slots that play it.` } : {}) });
    onSaved(result.prompt);
  });
  const preview = () => run("preview", async () => {
    setPreviewUrl(null);
    setPreviewUrl((await send<{ previewUrl: string }>("/api/admin/prompts/preview", "POST", { text: text.trim(), voice })).previewUrl);
  }, e => toastFailure("Preview not made", e, failure));
  const upload = (file: File) => run("upload", async () => {
    if (!id) return;
    if (file.size > UPLOAD_MAX_BYTES) throw new ApiError(413, "audio_too_large", null);
    const result = await send<{ prompt: LibraryPrompt }>(`/api/admin/prompts/${encodeURIComponent(id)}/audio`, "POST", file, true);
    setSource("upload"); onSaved(result.prompt);
    toast(`Recording uploaded for “${result.prompt.name}”`, { tone: "success" });
  });
  const savedPreview = source === "ai" && prompt?.voice === voice && prompt.text === text ? prompt.ai.previewUrl : source === "upload" ? prompt?.upload.previewUrl ?? null : null;
  const playable = previewUrl ?? savedPreview;
  return <div className={styles.prompt} role="group" aria-label={prompt ? `Prompt ${prompt.name}` : "New prompt"}>
    {prompt && prompt.usedBy > 1 && <p className={styles.shared}>Used on {prompt.usedBy} slots. Changes here apply to all of them.</p>}
    <Field name={`prompts.${slot}.name`} label="Prompt name" width="medium">{props => <input {...props} className="fx-input" value={name} maxLength={80} onChange={e => setName(e.target.value)} />}</Field>
    <Field name={`prompts.${slot}.text`} label="Words" hint={`Up to ${PROMPT_TEXT_MAX} characters. Always kept: the carrier reads them whenever there is no audio to play.`}>{props =>
      <textarea {...props} className="fx-textarea" value={text} maxLength={PROMPT_TEXT_MAX} onChange={e => { setText(e.target.value); setPreviewUrl(null); }} />}</Field>
    <Field name={`prompts.${slot}.source`} label="Voice" width="medium">{props =>
      <select {...props} className="fx-select" value={source} onChange={e => { setSource(e.target.value as Source); setPreviewUrl(null); }}>
        <option value="carrier">Carrier voice (reads the words)</option>
        <option value="ai" disabled={!ai.available && source !== "ai"}>AI voice</option>
        <option value="upload" disabled={!prompt}>Upload recording</option>
      </select>}</Field>
    {!ai.available && source === "ai" && <p className={styles.reason}>{VOICE_UNAVAILABLE_COPY[ai.reason]}</p>}
    {!prompt && <p className={styles.reason}>Create the prompt first, then upload a recording for it.</p>}
    {source === "ai" && <Field name={`prompts.${slot}.voice`} label="AI voice" width="medium">{props =>
      <select {...props} className="fx-select" value={voice} onChange={e => { setVoice(e.target.value); setPreviewUrl(null); }}>
        {voices.map(v => <option key={v.id} value={v.id}>{v.label}</option>)}</select>}</Field>}
    {source === "upload" && id && <Field name={`prompts.${slot}.audio`} label="Recording" hint="A 16-bit mono WAV at 8 or 16 kHz, or an MP3; up to 5 MB and 60 seconds. Uploading saves it straight away.">{props =>
      <input {...props} type="file" className="fx-input" accept="audio/wav,audio/x-wav,audio/mpeg,.wav,.mp3" disabled={!!busy}
        onChange={e => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void upload(file); }} />}</Field>}
    {prompt && <p className={styles.status} role="status">{hearsLine(prompt, library.voices)}</p>}
    {playable && <audio className={styles.player} controls src={playable} aria-label="Preview" />}
    {error && <Alert tone="danger" live="assertive">{error}</Alert>}
    <div className={styles.buttons}>
      {source === "ai" && <button type="button" className="fx-btn fx-btn-sm" disabled={!!busy || !ai.available || !text.trim()} onClick={() => void preview()}>
        {busy === "preview" ? "Making preview…" : "Preview"}</button>}
      {source === "carrier" && <span className={styles.note}>The carrier voice can’t be previewed here. Place a test call to hear it.</span>}
      <button type="button" className="fx-btn fx-btn-sm fx-btn-primary" disabled={!!busy || !dirty || !name.trim() || !text.trim() || (source === "upload" && !prompt?.upload.ready)}
        onClick={() => void save()}>{busy === "save" ? (source === "ai" ? "Saving and voicing…" : "Saving…") : prompt ? "Save prompt" : "Create prompt"}</button>
      {onCancel && <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost" disabled={!!busy} onClick={onCancel}>Cancel</button>}
    </div>
  </div>;
}
