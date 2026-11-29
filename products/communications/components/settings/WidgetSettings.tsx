"use client";
import { useEffect, useMemo, useState } from "react";
import { api, ApiError, errorMessage, write } from "@/lib/client/api";
import { CopyField } from "@/packages/brand/react/copy";
import type { EmbedSettingsView, StaffWorkspace } from "@/lib/client/types";
import { CONTRAST_FLOOR, contrastRatio, inkFor, isHexColour, typedAccent } from "@/lib/embed/accent";
import { COPY_KEYS, type CopyKey } from "@/lib/embed/copy";
import { ErrorNotice } from "../ErrorNotice";
import { Card, Select } from "@/packages/brand/react/controls";
import { Field, Fieldset } from "@/packages/brand/react/Form";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Loading, SkeletonCard } from "@/packages/brand/react/Skeleton";
import { Alert } from "@/packages/brand/react/Notice";
import { toastError } from "@/packages/brand/react/Toaster";
import { SettingsScreen, StateChip } from "./SettingsScreen";
import { OriginList } from "./OriginList";
import { originProblems, originRows, originsToSave, type OriginRow } from "./origins-draft";
import "./settings.css";

const MARK_MAX = 256 * 1024;
const MARK_TYPES = ["image/png", "image/jpeg", "image/webp"];
const COPY_KEY_LIST = Object.keys(COPY_KEYS) as CopyKey[];
// "messagePlaceholder" reads as "Message placeholder" on the card.
const wordsLabel = (key: string) => key.replace(/([A-Z])/g, " $1").toLowerCase().replace(/^./, (c) => c.toUpperCase());

export function WidgetSettings({ workspace }: { workspace: StaffWorkspace }) {
  return (
    <SettingsScreen
      title="Website widget"
      description="One script tag puts this chat on your website. Everything a visitor sees is set here, per inbox. Only origins you list can show it."
      managedBy="manage the widget"
      admin={workspace.user.role === "admin"}
    >
      {workspace.inboxes.map((inbox) => (
        <WidgetCard key={inbox.id} inboxId={inbox.id} name={inbox.name} userId={workspace.user.id} />
      ))}
    </SettingsScreen>
  );
}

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

function WidgetCard({ inboxId, name, userId }: { inboxId: string; name: string; userId: string }) {
  const headers = { "X-Communications-User": userId };
  const [view, setView] = useState<EmbedSettingsView>();
  const [draft, setDraft] = useState<Draft>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [loadError, setLoadError] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let cancelled = false;
    api<EmbedSettingsView>(`/inboxes/${inboxId}/embed`, { headers })
      .then((data) => {
        if (cancelled) return;
        setLoadError("");
        setView(data);
        setDraft(draftOf(data));
      })
      .catch((error) => !cancelled && setLoadError(errorMessage(error)));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inboxId, userId, reload]);
  if (loadError)
    return (
      <Card role="region" aria-label={name} title={name}>
        <ErrorNotice retryLabel="Reload widget settings" onRetry={() => setReload((n) => n + 1)}>
          {loadError}
        </ErrorNotice>
      </Card>
    );
  if (!view || !draft)
    return (
      <Loading label={`Loading ${name}`}>
        <SkeletonCard lines={6} />
      </Loading>
    );
  const accent = isHexColour(typedAccent(draft.accent)) ? typedAccent(draft.accent).toUpperCase() : view.appearance.accent;
  const contrast = contrastRatio(accent, inkFor(accent));
  const problems = originProblems(draft.allowedOrigins, view.originsMax);
  const blocked = Object.keys(problems).length > 0;
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft({ ...draft, [key]: value });
    setSaved("");
    setError("");
  };
  async function save() {
    if (!draft || busy) return;
    setBusy(true);
    setError("");
    setSaved("");
    try {
      const next = await write<EmbedSettingsView>(
        `/inboxes/${inboxId}/embed`,
        {
          expectedRevision: view!.revision,
          allowedOrigins: originsToSave(draft.allowedOrigins),
          title: draft.title.trim() || null,
          greeting: draft.greeting,
          introHeading: draft.introHeading,
          introBody: draft.introBody,
          startLabel: draft.startLabel,
          waitingLine: draft.waitingLine,
          resolvedLine: draft.resolvedLine,
          workingLine: draft.workingLine,
          emailField: draft.emailField,
          accent: draft.accent.trim() ? typedAccent(draft.accent) : null,
          launcherPosition: draft.launcherPosition,
          markImage: draft.markImage,
          // Empty means the default; only overrides are sent, and the map replaces the stored one whole.
          copy: Object.fromEntries(Object.entries(draft.copy).filter(([, value]) => value.trim())),
        },
        "PATCH",
        headers,
      );
      setView(next);
      setDraft(draftOf(next));
      setSaved("Saved.");
    } catch (error) {
      const said = error instanceof ApiError && error.code === "embed_settings_changed"
        ? "Widget settings changed elsewhere. Refresh this page to load the latest values."
        : errorMessage(error);
      setError(said);
      toastError("Could not save the widget", said);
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
  const line = (label: string, key: keyof Draft, max: number, multiline = false) => (
    <Field key={key} label={label}>
      {multiline ? (
        <Textarea maxLength={max} value={String(draft[key] ?? "")} onChange={(e) => set(key, e.target.value as never)} />
      ) : (
        <Input maxLength={max} value={String(draft[key] ?? "")} onChange={(e) => set(key, e.target.value as never)} />
      )}
    </Field>
  );
  return (
    <Card role="region" aria-label={name}
      title={name}
      subtitle={`Visitors see this inbox as “${view.appearance.title}”.`}
      actions={
        view.embeddable ? (
          <StateChip tone="success">Embeddable</StateChip>
        ) : (
          <StateChip tone="quiet">No origin listed</StateChip>
        )
      }
    >
      <form
        className="settings-body"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Fieldset legend="Where it may appear" disabled={busy}>
          <OriginList
            rows={draft.allowedOrigins}
            max={view.originsMax}
            problems={problems}
            disabled={busy}
            onChange={(rows) => set("allowedOrigins", rows)}
          />
        </Fieldset>
        <Fieldset legend="Words" disabled={busy}>
          <Field label="Title" hint="Empty keeps the inbox's own name.">
            <Input maxLength={60} value={draft.title} placeholder={view.appearance.title} onChange={(e) => set("title", e.target.value)} />
          </Field>
          {line("Greeting", "greeting", 120)}
          {line("Intro heading", "introHeading", 80)}
          {line("Intro body", "introBody", 300, true)}
          {line("Start button", "startLabel", 40)}
          {line("Waiting line", "waitingLine", 160)}
          {line("Resolved line", "resolvedLine", 160)}
          {line("Agent working line", "workingLine", 160)}
          <Field label="Email field">
            <Select value={draft.emailField} onChange={(e) => set("emailField", e.target.value as Draft["emailField"])}>
              <option value="optional">Optional</option>
              <option value="required">Required</option>
              <option value="hidden">Hidden</option>
            </Select>
          </Field>
          <MoreWords copy={draft.copy} onChange={(copy) => set("copy", copy)} />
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
              <button type="button" className="fx-btn fx-btn-ghost" onClick={() => set("markImage", null)}>
                Remove mark
              </button>
            </div>
          )}
        </Fieldset>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {saved && (
          <p role="status" className="fx-hint">
            {saved}
          </p>
        )}
        <div className="fx-page-actions">
          <button className="fx-btn fx-btn-primary" disabled={busy || blocked}>
            {busy ? "Saving…" : "Save widget"}
          </button>
          <a className="fx-btn" href={view.previewPath} target="_blank" rel="noreferrer">
            Open preview
          </a>
          {blocked && <span className="fx-hint">Fix the origins marked above to save.</span>}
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

/**
 * Every other line a visitor reads — forty-three of them, each with a default.
 * They are behind a disclosure with a search box over them, because the one
 * thing an operator comes here to do is change one line whose name they half
 * remember, and scrolling forty-three fields for it is the whole task.
 */
function MoreWords({ copy, onChange }: { copy: Record<string, string>; onChange: (copy: Record<string, string>) => void }) {
  const [query, setQuery] = useState("");
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return COPY_KEY_LIST;
    // The default text is searched too: an operator looking for "Write your message…"
    // knows the sentence on their site, never that Culpeo calls it messagePlaceholder.
    return COPY_KEY_LIST.filter(
      (key) => wordsLabel(key).toLowerCase().includes(needle) || COPY_KEYS[key].default.toLowerCase().includes(needle),
    );
  }, [query]);
  const overridden = COPY_KEY_LIST.filter((key) => copy[key]?.trim()).length;
  return (
    <details className="settings-more">
      <summary>
        More words {overridden > 0 ? `· ${overridden} changed` : `· ${COPY_KEY_LIST.length} defaults`}
      </summary>
      <p className="fx-hint">Every other line the visitor reads. Leave a field empty to keep the default shown in it.</p>
      <Field label="Find a line" hint={`${shown.length} of ${COPY_KEY_LIST.length} shown.`}>
        <Input
          type="search"
          value={query}
          placeholder="send, email, reconnect…"
          onChange={(e) => setQuery(e.target.value)}
        />
      </Field>
      {shown.length === 0 ? (
        <EmptyState
          bare
          filtered
          headingLevel={3}
          title="No line matches"
          hint="Search the words a visitor sees, or the name Culpeo gives the line."
        />
      ) : (
        shown.map((key) => (
          <Field key={key} label={wordsLabel(key)}>
            <Input
              maxLength={COPY_KEYS[key].max}
              value={copy[key] ?? ""}
              placeholder={COPY_KEYS[key].default}
              onChange={(e) => onChange({ ...copy, [key]: e.target.value })}
            />
          </Field>
        ))
      )}
    </details>
  );
}
