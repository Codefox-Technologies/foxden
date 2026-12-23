"use client";
import { useMemo, useState } from "react";
import { ApiError, errorMessage, write } from "@/lib/client/api";
import { CopyField } from "@/packages/brand/react/copy";
import type { EmbedSettingsView } from "@/lib/client/types";
import { CONTRAST_FLOOR, contrastRatio, inkFor, isHexColour, typedAccent } from "@/lib/embed/accent";
import { COPY_KEYS, type CopyKey } from "@/lib/embed/copy";
import { Button, Card, FieldError, Select } from "@/packages/brand/react/controls";
import { Field, Fieldset } from "@/packages/brand/react/Form";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Alert } from "@/packages/brand/react/Notice";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { CardPending, StateChip, useSettings } from "./card";
import { OriginList } from "./OriginList";
import { originProblems, originRows, originsToSave, type OriginRow } from "./origins-draft";
import "../settings/settings.css";

const MARK_MAX = 256 * 1024;
const MARK_TYPES = ["image/png", "image/jpeg", "image/webp"];
const COPY_KEY_LIST = Object.keys(COPY_KEYS) as CopyKey[];
// "messagePlaceholder" reads as "Message placeholder" on the card.
const wordsLabel = (key: string) => key.replace(/([A-Z])/g, " $1").toLowerCase().replace(/^./, (c) => c.toUpperCase());

// How this channel's chat looks and speaks, on its own page and on the sites that carry the widget.

type Draft = {
  allowedOrigins: OriginRow[];
  title: string;
  greeting: string;
  introHeading: string;
  introBody: string;
  startLabel: string;
  waitingLine: string;
  resolvedLine: string;
  workingLine: string;
  emailField: EmbedSettingsView["emailField"];
  accent: string;
  launcherPosition: EmbedSettingsView["launcherPosition"];
  markImage: string | null;
  copy: Record<string, string>;
};

function draftOf(view: EmbedSettingsView): Draft {
  return {
    allowedOrigins: originRows(view.allowedOrigins),
    title: view.title ?? "",
    greeting: view.greeting,
    introHeading: view.introHeading,
    introBody: view.introBody,
    startLabel: view.startLabel,
    waitingLine: view.waitingLine,
    resolvedLine: view.resolvedLine,
    workingLine: view.workingLine,
    emailField: view.emailField,
    accent: view.accent ?? "",
    launcherPosition: view.launcherPosition,
    markImage: view.markImage,
    copy: { ...view.copy },
  };
}

export function WebsiteChat({ inboxId, userId }: { inboxId: string; userId: string }) {
  const { data, setData, error, reload } = useSettings<EmbedSettingsView>(`/inboxes/${inboxId}/embed`, userId);
  if (!data) return <CardPending title="Website chat" error={error} reload={reload} />;
  return <ChatForm key={data.revision} inboxId={inboxId} userId={userId} view={data} saved={setData} />;
}

function ChatForm({ inboxId, userId, view, saved }: { inboxId: string; userId: string; view: EmbedSettingsView; saved: (view: EmbedSettingsView) => void }) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(view));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const accent = isHexColour(typedAccent(draft.accent)) ? typedAccent(draft.accent).toUpperCase() : view.appearance.accent;
  const contrast = contrastRatio(accent, inkFor(accent));
  const problems = originProblems(draft.allowedOrigins, view.originsMax);
  const blocked = Object.keys(problems).length > 0;
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setError("");
  };
  async function save() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const next = await write<EmbedSettingsView>(
        `/inboxes/${inboxId}/embed`,
        {
          expectedRevision: view.revision,
          allowedOrigins: originsToSave(draft.allowedOrigins),
          title: draft.title.trim() || null,
          greeting: draft.greeting,
          introHeading: draft.introHeading.trim() || view.introHeading,
          introBody: draft.introBody,
          startLabel: draft.startLabel.trim() || view.startLabel,
          waitingLine: draft.waitingLine.trim() || view.waitingLine,
          resolvedLine: draft.resolvedLine.trim() || view.resolvedLine,
          workingLine: draft.workingLine.trim() || view.workingLine,
          emailField: draft.emailField,
          accent: draft.accent.trim() ? typedAccent(draft.accent) : null,
          launcherPosition: draft.launcherPosition,
          markImage: draft.markImage,
          // Empty means the default; only overrides are sent, and the map replaces the stored one whole.
          copy: Object.fromEntries(Object.entries(draft.copy).filter(([, value]) => value.trim())),
        },
        "PATCH",
        { "X-Communications-User": userId },
      );
      toast("Website chat saved.", { tone: "success" });
      saved(next);
    } catch (error) {
      const said = error instanceof ApiError && error.code === "embed_settings_changed"
        ? "These settings changed elsewhere. Refresh this page to load them."
        : errorMessage(error);
      setError(said);
      toastError("Could not save the website chat", said);
    } finally {
      setBusy(false);
    }
  }
  function pickMark(file: File | undefined) {
    if (!file) return;
    if (!MARK_TYPES.includes(file.type)) return setError("The mark must be a PNG, JPEG or WebP image.");
    if (file.size > MARK_MAX) return setError("The mark is at most 256 KB.");
    const reader = new FileReader();
    reader.onload = () => set("markImage", String(reader.result));
    reader.readAsDataURL(file);
  }
  // The lines with a column of their own that few channels change, listed with every other line under "All the words".
  const own = (label: string, key: "introHeading" | "startLabel" | "waitingLine" | "resolvedLine" | "workingLine", max: number): Line => ({
    key, label, max, value: draft[key], placeholder: view[key], onChange: (value) => set(key, value),
  });
  const lines: Line[] = [
    own("Intro heading", "introHeading", 80),
    own("Start button", "startLabel", 40),
    own("Waiting line", "waitingLine", 160),
    own("Resolved line", "resolvedLine", 160),
    own("Agent working line", "workingLine", 160),
    ...COPY_KEY_LIST.map((key) => ({
      key, label: wordsLabel(key), max: COPY_KEYS[key].max, value: draft.copy[key] ?? "", placeholder: COPY_KEYS[key].default,
      onChange: (value: string) => set("copy", { ...draft.copy, [key]: value }),
    })),
  ];
  return (
    <Card
      role="region"
      aria-label="Website chat"
      title="Website chat"
      subtitle={`Visitors see it as “${view.appearance.title}”.`}
      actions={<StateChip tone={view.embeddable ? "success" : "quiet"}>{view.embeddable ? "On your site" : "Own page only"}</StateChip>}
    >
      <form
        className="settings-body"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <OriginList
          rows={draft.allowedOrigins}
          max={view.originsMax}
          problems={problems}
          disabled={busy}
          onChange={(rows) => set("allowedOrigins", rows)}
        />
        <Fieldset legend="Words" disabled={busy}>
          <Field label="Title" hint="Empty shows your company's name.">
            <Input maxLength={60} value={draft.title} placeholder={view.appearance.title} onChange={(e) => set("title", e.target.value)} />
          </Field>
          <Field label="Greeting">
            <Input required maxLength={120} value={draft.greeting} onChange={(e) => set("greeting", e.target.value)} />
          </Field>
          <Field label="Intro">
            <Textarea required maxLength={300} value={draft.introBody} onChange={(e) => set("introBody", e.target.value)} />
          </Field>
          <Field label="Ask for an email address">
            <Select value={draft.emailField} onChange={(e) => set("emailField", e.target.value as Draft["emailField"])}>
              <option value="optional">Optional</option>
              <option value="required">Required</option>
              <option value="hidden">Hidden</option>
            </Select>
          </Field>
          <AllWords lines={lines} />
        </Fieldset>
        <Fieldset legend="Look" disabled={busy}>
          {/* An inbox with no accent of its own wears the company's, where Codefox Admin holds one, and says so. */}
          <Field
            label="Accent"
            hint={
              !view.companyBrand.accent
                ? "A six-digit hex colour. Empty keeps Culpeo's own."
                : draft.accent.trim()
                  ? "A six-digit hex colour. Empty keeps the one from your company brand, set in Admin."
                  : "From your company brand, set in Admin. Type a six-digit hex colour to use another for this inbox."
            }
          >
            <Input maxLength={7} value={draft.accent} placeholder={view.companyBrand.accent ?? view.appearance.accent} onChange={(e) => set("accent", e.target.value)} />
          </Field>
          <div className="settings-row">
            <span className="settings-swatch" style={{ background: accent, color: inkFor(accent) }} aria-hidden>
              Aa
            </span>
            {contrast < CONTRAST_FLOOR && (
              <Alert tone="warning" size="sm">
                Button text on this accent is {contrast.toFixed(2)}:1; aim for {CONTRAST_FLOOR}:1.
              </Alert>
            )}
          </div>
          <Field label="Launcher position">
            <Select value={draft.launcherPosition} onChange={(e) => set("launcherPosition", e.target.value as Draft["launcherPosition"])}>
              <option value="right">Bottom right</option>
              <option value="left">Bottom left</option>
            </Select>
          </Field>
          <Field
            label="Mark"
            hint={
              !draft.markImage && view.companyBrand.markImage
                ? "From your company brand, set in Admin. Choose a PNG, JPEG or WebP up to 256 KB to use another for this inbox."
                : "PNG, JPEG or WebP, up to 256 KB."
            }
          >
            <Input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => pickMark(e.target.files?.[0])} />
          </Field>
          {!draft.markImage && view.companyBrand.markImage && (
            <div className="settings-row">
              <img className="settings-mark" src={view.companyBrand.markImage} alt="" width={44} height={44} />
            </div>
          )}
          {draft.markImage && (
            <div className="settings-row">
              <img className="settings-mark" src={draft.markImage} alt="" width={44} height={44} />
              <Button type="button" variant="ghost" onClick={() => set("markImage", null)}>
                Remove mark
              </Button>
            </div>
          )}
        </Fieldset>
        <FieldError>{error}</FieldError>
        <div className="fx-page-actions">
          <Button variant="primary" loading={busy} loadingLabel="Saving…" disabled={blocked}>
            Save website chat
          </Button>
          {blocked && <span className="fx-hint">Fix the sites marked above to save.</span>}
        </div>
      </form>
      <div className="settings-body">
        {/* Not a `Field`: the control is a pair, and its label would point at whichever
            half got the id. The copy button carries its own name. */}
        <div className="fx-field">
          <span className="fx-label">Install snippet</span>
          <CopyField value={view.snippet} label="Install snippet" action="Copy snippet">
            <code className="fx-copy-value">{view.snippet}</code>
          </CopyField>
          <p className="fx-hint">One script tag, anywhere in the page&apos;s HTML.</p>
        </div>
      </div>
    </Card>
  );
}

type Line = { key: string; label: string; max: number; value: string; placeholder?: string; onChange: (value: string) => void };

/** Every other line a visitor reads, folded away behind a search: whoever opens it wants one line, by the words in it. */
function AllWords({ lines }: { lines: Line[] }) {
  const [query, setQuery] = useState("");
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? lines.filter((line) => [line.label, line.value, line.placeholder ?? ""].some((text) => text.toLowerCase().includes(needle))) : lines;
  }, [query, lines]);
  return (
    <details className="settings-more">
      <summary>All the words</summary>
      <Field label="Find a line" hint={`${shown.length} of ${lines.length}. An empty field keeps the words shown in it.`}>
        <Input type="search" value={query} placeholder="send, email, reconnect…" onChange={(e) => setQuery(e.target.value)} />
      </Field>
      {shown.length === 0 ? (
        <EmptyState bare filtered headingLevel={3} title="No line matches" hint="Search the words a visitor sees." />
      ) : (
        shown.map((line) => (
          <Field key={line.key} label={line.label}>
            <Input maxLength={line.max} value={line.value} placeholder={line.placeholder} onChange={(e) => line.onChange(e.target.value)} />
          </Field>
        ))
      )}
    </details>
  );
}
