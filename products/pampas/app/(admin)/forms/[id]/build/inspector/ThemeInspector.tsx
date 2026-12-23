"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { Trash2 } from "lucide-react";
import {
  THEME_PRESETS,
  checkImageUrl,
  type FormDefinition,
  type Theme,
} from "@codefoxai/pampas-core";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Fieldset } from "@/packages/brand/react/FormLayout";
import { Button, IconButton, Label, Select, Textarea } from "@/packages/brand/react/controls";
import { cn } from "@/lib/cn";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/packages/brand/react/Dialog";
import { Input } from "@/components/ui/input";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";
import { contrastRatio } from "@/packages/brand/src/contrast.mjs";
import { selectThemePreset, updateTheme } from "@/lib/builder/commands";
import type {
  Command,
  CssReportEntry,
  IssuesByPath,
  ThemePresetOption,
} from "@/lib/builder/types";
import { ImageUpload } from "./ImageUpload";
import { InlineIssues, issueProps, type InspectorIssue } from "./issues";
import { useLiveText } from "./live-text";

export type SaveThemePreset = (
  name: string,
  theme: Theme,
) => Promise<{ id: string } | { error: string }>;

export type InstallFont = (catalogId: string) => Promise<{ family: string } | { error: string }>;

export type DeleteThemePreset = (id: string) => Promise<{ error?: string }>;

const DEN_VISUALS = {
  accent: "#A4604E",
  background: "#FAF8F5",
  text: "#221F1A",
  border: "#D8D2C6",
  radius: 8,
} as const;

const HEX = /^#[0-9A-Fa-f]{6}$/;

function effectiveTheme(theme: Theme, customPresets: ThemePresetOption[]): Theme {
  const preset = THEME_PRESETS.find((item) => item.id === theme.presetId)
    ?? customPresets.find((item) => item.id === theme.presetId);
  const defaults: Theme = {
    density: "regular",
    buttonStyle: "solid",
    progressStyle: "bar",
    customCss: "",
    ...DEN_VISUALS,
  };
  return {
    ...defaults,
    ...preset?.theme,
    ...theme,
  };
}

function useDraftCommit<T>(value: T, onCommit: (value: T) => void) {
  const [draft, setDraftState] = useState(value);
  const draftRef = useRef(value);
  const committedRef = useRef(value);
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;

  const setDraft = useCallback((next: T) => {
    draftRef.current = next;
    setDraftState(next);
  }, []);

  const commit = useCallback((next: T = draftRef.current) => {
    setDraft(next);
    if (Object.is(next, committedRef.current)) return;
    committedRef.current = next;
    onCommitRef.current(next);
  }, [setDraft]);

  useEffect(() => {
    draftRef.current = value;
    committedRef.current = value;
    setDraftState(value);
  }, [value]);

  return { draft, setDraft, commit };
}

function ColorControl({
  id,
  label,
  value,
  issues = [],
  onCommit,
}: {
  id: string;
  label: string;
  value: string;
  issues?: InspectorIssue[];
  onCommit: (value: string) => void;
}) {
  const pickerRef = useRef<HTMLInputElement>(null);
  // Saved as typed, but only once it is a colour: "red" stays a draft with its message.
  const { draft, setDraft, flush } = useLiveText(
    value,
    (next) => onCommit(next.toUpperCase()),
    (next) => HEX.test(next),
  );
  const valid = HEX.test(draft);
  const hexId = `${id}-hex`;
  const shown = [...(valid ? [] : ["Use a six-digit hex colour, like #A4604E."]), ...issues];

  useEffect(() => {
    const picker = pickerRef.current;
    if (!picker) return;
    picker.addEventListener("change", flush);
    return () => picker.removeEventListener("change", flush);
  }, [flush]);

  return (
    <div className="space-y-1.5">
      <Label htmlFor={`${id}-hex`}>{label}</Label>
      <div className="flex items-center gap-2">
        <input
          ref={pickerRef}
          id={`${id}-picker`}
          type="color"
          aria-label={`${label} colour`}
          className="fx-input size-9 shrink-0 cursor-pointer p-1"
          // the swatch shows the colour in use until the typed one is valid
          value={valid ? draft : value}
          onInput={(event) => setDraft(event.currentTarget.value.toUpperCase())}
          onBlur={flush}
        />
        <Input
          id={hexId}
          className="font-mono uppercase"
          value={draft}
          maxLength={7}
          {...issueProps(hexId, shown)}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onBlur={flush}
        />
      </div>
      <InlineIssues inputId={hexId} issues={shown} />
    </div>
  );
}

function RadiusControl({
  value,
  onCommit,
}: {
  value: number;
  onCommit: (value: number) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const { draft, setDraft, commit } = useDraftCommit(value, onCommit);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const handleChange = () => commit(Number(input.value));
    input.addEventListener("change", handleChange);
    return () => input.removeEventListener("change", handleChange);
  }, [commit]);

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor="theme-radius">Radius</Label>
        <output htmlFor="theme-radius" className="font-mono text-xs text-muted">
          {draft}px
        </output>
      </div>
      <input
        ref={inputRef}
        id="theme-radius"
        type="range"
        className="w-full accent-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        min={0}
        max={32}
        value={draft}
        onInput={(event) => setDraft(Number(event.currentTarget.value))}
        onBlur={() => commit()}
      />
    </div>
  );
}

function LiveInput({
  id,
  label,
  value,
  type = "text",
  placeholder,
  issues = [],
  onCommit,
}: {
  id: string;
  label: string;
  value: string;
  type?: "text" | "url";
  placeholder?: string;
  issues?: InspectorIssue[];
  onCommit: (value: string) => void;
}) {
  // An address (or an uploaded image's path) is saved once it reads as one, so a half-typed URL never blocks the save.
  const { draft, setDraft, flush } = useLiveText(
    value,
    (next) => onCommit(next.trim()),
    (next) => type !== "url" || next.trim() === "" || URL.canParse(next.trim()) || !checkImageUrl(next.trim(), false),
  );
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type={type}
        value={draft}
        placeholder={placeholder}
        {...issueProps(id, issues)}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={flush}
      />
      <InlineIssues inputId={id} issues={issues} />
    </div>
  );
}

function CssEditor({
  value,
  report,
  onCommit,
}: {
  value: string;
  report: CssReportEntry[];
  onCommit: (value: string) => void;
}) {
  const { draft, setDraft, flush } = useLiveText(value, onCommit);
  return (
    <div className="space-y-1.5">
      <Label htmlFor="theme-custom-css">Custom CSS</Label>
      <Textarea
        id="theme-custom-css"
        className="min-h-48 font-mono text-xs"
        rows={10}
        value={draft}
        spellCheck={false}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={flush}
      />
      <div aria-live="polite" className="space-y-1">
        {report.map((entry, index) => (
          <p key={`${entry.reason}:${entry.at}:${index}`} className="font-mono text-xs text-danger">
            stripped {entry.reason} at {entry.at}
          </p>
        ))}
      </div>
    </div>
  );
}

/** A preset reads as its palette, not its name — three colour stops, the actual
 * radius and the actual type, so choosing is looking rather than guessing. */
function PresetSwatch({
  name,
  theme,
  selected,
  onSelect,
}: {
  name: string;
  theme: Partial<Theme>;
  selected: boolean;
  onSelect: () => void;
}) {
  const background = theme.background ?? DEN_VISUALS.background;
  const text = theme.text ?? DEN_VISUALS.text;
  const accent = theme.accent ?? DEN_VISUALS.accent;
  const border = theme.border ?? DEN_VISUALS.border;
  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={`Theme preset ${name}`}
      onClick={onSelect}
      className={cn(
        "rounded-lg border p-1.5 text-left press focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
        selected ? "border-accent bg-accent-soft" : "border-border hover:border-accent",
      )}
    >
      <span
        aria-hidden="true"
        className="flex h-11 flex-col justify-between overflow-hidden p-1.5"
        style={{
          background,
          color: text,
          border: `1px solid ${border}`,
          borderRadius: `${theme.radius ?? DEN_VISUALS.radius}px`,
          fontFamily: theme.fontFamily ?? "inherit",
        }}
      >
        <span className="text-xs font-semibold leading-none">Aa</span>
        <span
          className="h-2.5 w-9"
          style={{ background: accent, borderRadius: `${Math.min(theme.radius ?? DEN_VISUALS.radius, 6)}px` }}
        />
      </span>
      <span className="mt-1 block truncate px-0.5 text-xs text-fg">{name}</span>
    </button>
  );
}

export function ThemeInspector({
  def,
  customPresets,
  installedFamilies,
  moreFonts,
  installFont,
  onFontInstalled,
  cssReport,
  dispatch,
  savePreset,
  deletePreset,
  onPresetSaved,
  onPresetDeleted,
  issuesByPath = {},
  formId,
}: {
  def: FormDefinition;
  customPresets: ThemePresetOption[];
  installedFamilies: string[];
  /** Catalog fonts this server does not hold yet, offered to a manager: choosing one downloads it. */
  moreFonts: { id: string; family: string }[];
  installFont: InstallFont;
  onFontInstalled: (family: string) => void;
  cssReport: CssReportEntry[];
  dispatch: (command: Command | null) => void;
  savePreset: SaveThemePreset;
  deletePreset: DeleteThemePreset;
  onPresetSaved: (preset: ThemePresetOption) => void;
  onPresetDeleted: (id: string) => void;
  issuesByPath?: IssuesByPath;
  /** Where uploads go; without it the image settings are URL-only. */
  formId?: string;
}) {
  const themeIssues = (key: string) => issuesByPath[`theme.${key}`] ?? [];
  const [dialogOpen, setDialogOpen] = useState(false);
  const [presetName, setPresetName] = useState("");
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [savePending, startSave] = useTransition();
  const [deletePending, startDelete] = useTransition();
  const [fontPending, startFont] = useTransition();
  const theme = effectiveTheme(def.theme, customPresets);
  const currentCustomPreset = customPresets.find((preset) => preset.id === def.theme.presetId);
  const onAccent = theme.onAccent ?? "#FFFFFF";
  const accentContrast = contrastRatio(onAccent, theme.accent ?? DEN_VISUALS.accent);

  function choosePreset(id: string) {
    if (!id) {
      dispatch(updateTheme({ presetId: undefined }));
      return;
    }
    const preset = THEME_PRESETS.find((item) => item.id === id)
      ?? customPresets.find((item) => item.id === id);
    if (preset) dispatch(selectThemePreset(preset.id, preset.theme));
  }

  function chooseFont(value: string) {
    if (!value) return;
    if (!value.startsWith("add:")) {
      dispatch(updateTheme({ fontFamily: value }));
      return;
    }
    startFont(async () => {
      try {
        const result = await installFont(value.slice("add:".length));
        if ("error" in result) {
          toastError("Could not add the font", result.error);
          return;
        }
        onFontInstalled(result.family);
        dispatch(updateTheme({ fontFamily: result.family }));
      } catch (error) {
        if (isRedirect(error)) throw error;
        toastError("Could not add the font", error);
      }
    });
  }

  function themeForPreset(): Theme {
    const { presetId: _presetId, ...resolved } = theme;
    return resolved as Theme;
  }

  function submitPreset() {
    const name = presetName.trim();
    if (!name) {
      setDialogError("Enter a preset name.");
      return;
    }
    const savedTheme = themeForPreset();
    startSave(async () => {
      let result: Awaited<ReturnType<SaveThemePreset>>;
      try {
        result = await savePreset(name, savedTheme);
      } catch (error) {
        if (isRedirect(error)) throw error;
        // Not about the name, so not under it: the dialog stays open to try again.
        toastError("Could not save the theme preset", error);
        return;
      }
      if ("error" in result) {
        setDialogError(result.error);
        // ponytail: the action answers one string; the name ones stay inline only. A `field` on its result if this grows.
        if (!/name/i.test(result.error)) toastError("Could not save the theme preset", result.error);
        return;
      }
      onPresetSaved({ id: result.id, name, theme: savedTheme });
      setDialogOpen(false);
      setPresetName("");
      setDialogError(null);
      toast("Theme preset saved.");
    });
  }

  function removeCurrentPreset() {
    if (!currentCustomPreset) return;
    startDelete(async () => {
      let result: Awaited<ReturnType<DeleteThemePreset>>;
      try {
        result = await deletePreset(currentCustomPreset.id);
      } catch (error) {
        if (isRedirect(error)) throw error;
        toastError("Could not delete the theme preset", error);
        return;
      }
      if (result.error) {
        toastError("Could not delete the theme preset", result.error);
        return;
      }
      onPresetDeleted(currentCustomPreset.id);
      dispatch(updateTheme({ presetId: undefined }));
      toast("Theme preset deleted.");
    });
  }

  return (
    <div className="space-y-5">
      <SectionHead as="h3" title="Theme" />

      <div className="space-y-1.5">
        <span id="theme-preset-label" className="block text-sm font-medium text-fg">Preset</span>
        <div role="group" aria-labelledby="theme-preset-label" className="grid grid-cols-3 gap-1.5">
          {THEME_PRESETS.map((preset) => (
            <PresetSwatch
              key={preset.id}
              name={preset.name}
              theme={preset.theme}
              selected={def.theme.presetId === preset.id}
              onSelect={() => choosePreset(preset.id)}
            />
          ))}
        </div>
      </div>

      {customPresets.length > 0 ? (
        <div className="space-y-1.5">
          <Label htmlFor="theme-preset">Saved preset</Label>
          <div className="flex gap-2">
            <Select
              id="theme-preset"
              value={currentCustomPreset?.id ?? ""}
              onChange={(event) => choosePreset(event.currentTarget.value)}
            >
              <option value="">None</option>
              {customPresets.map((preset) => (
                <option key={preset.id} value={preset.id}>{preset.name}</option>
              ))}
            </Select>
            {currentCustomPreset ? (
              <IconButton
                type="button"
                variant="danger"
                aria-label={`Delete preset ${currentCustomPreset.name}`}
                disabled={deletePending}
                onClick={removeCurrentPreset}
              >
                <Trash2 aria-hidden="true" className="size-4" />
              </IconButton>
            ) : null}
          </div>
        </div>
      ) : null}

      <Fieldset legend="Colours" className="border-t border-border pt-4">
        <ColorControl
          id="theme-accent"
          issues={themeIssues("accent")}
          label="Accent hex"
          value={theme.accent ?? DEN_VISUALS.accent}
          onCommit={(accent) => dispatch(updateTheme({ accent }))}
        />
        <ColorControl
          id="theme-background"
          issues={themeIssues("background")}
          label="Background hex"
          value={theme.background ?? DEN_VISUALS.background}
          onCommit={(background) => dispatch(updateTheme({ background }))}
        />
        <ColorControl
          id="theme-text"
          issues={themeIssues("text")}
          label="Text hex"
          value={theme.text ?? DEN_VISUALS.text}
          onCommit={(text) => dispatch(updateTheme({ text }))}
        />
        <ColorControl
          id="theme-border"
          issues={themeIssues("border")}
          label="Border hex"
          value={theme.border ?? DEN_VISUALS.border}
          onCommit={(border) => dispatch(updateTheme({ border }))}
        />
        {accentContrast < 4.5 ? (
          <p role="status" className="text-xs text-danger">
            Contrast warning: button text on the accent is {accentContrast.toFixed(1)}:1; aim for 4.5:1.
          </p>
        ) : null}
      </Fieldset>

      <RadiusControl
        value={theme.radius ?? DEN_VISUALS.radius}
        onCommit={(radius) => dispatch(updateTheme({ radius }))}
      />

      <div className="space-y-1.5">
        <Label htmlFor="theme-density">Density</Label>
        <Select
          id="theme-density"
          value={theme.density ?? "regular"}
          onChange={(event) => dispatch(updateTheme({
            density: event.currentTarget.value as Theme["density"],
          }))}
        >
          <option value="compact">Compact</option>
          <option value="regular">Regular</option>
          <option value="relaxed">Relaxed</option>
        </Select>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="theme-installed-font">Font</Label>
        <Select
          id="theme-installed-font"
          value={installedFamilies.includes(theme.fontFamily ?? "") ? theme.fontFamily : ""}
          disabled={fontPending}
          onChange={(event) => chooseFont(event.currentTarget.value)}
        >
          <option value="">{fontPending ? "Adding the font…" : "Use the font stack below"}</option>
          {installedFamilies.map((family) => (
            <option key={family} value={family}>{family}</option>
          ))}
          {moreFonts.length > 0 ? (
            <optgroup label="Download to this server">
              {moreFonts.map((font) => (
                <option key={font.id} value={`add:${font.id}`}>{font.family}</option>
              ))}
            </optgroup>
          ) : null}
        </Select>
      </div>

      <LiveInput
        id="theme-font-stack"
        label="Font stack"
        value={theme.fontFamily ?? ""}
        placeholder="system-ui, sans-serif"
        issues={themeIssues("fontFamily")}
        onCommit={(fontFamily) => dispatch(updateTheme({ fontFamily: fontFamily || undefined }))}
      />
      <LiveInput
        id="theme-logo"
        label="Logo URL"
        type="url"
        value={theme.logo ?? ""}
        issues={themeIssues("logo")}
        onCommit={(logo) => dispatch(updateTheme({ logo: logo || undefined }))}
      />
      <ImageUpload
        formId={formId}
        label="Logo"
        value={theme.logo}
        onChange={(logo) => dispatch(updateTheme({ logo }))}
      />
      <LiveInput
        id="theme-background-image"
        label="Background image URL"
        type="url"
        value={theme.backgroundImage ?? ""}
        issues={themeIssues("backgroundImage")}
        onCommit={(backgroundImage) => dispatch(updateTheme({
          backgroundImage: backgroundImage || undefined,
        }))}
      />
      <ImageUpload
        formId={formId}
        label="Background image"
        value={theme.backgroundImage}
        onChange={(backgroundImage) => dispatch(updateTheme({ backgroundImage }))}
      />

      <div className="space-y-1.5">
        <Label htmlFor="theme-button-style">Button style</Label>
        <Select
          id="theme-button-style"
          value={theme.buttonStyle ?? "solid"}
          onChange={(event) => dispatch(updateTheme({
            buttonStyle: event.currentTarget.value as Theme["buttonStyle"],
          }))}
        >
          <option value="solid">Solid</option>
          <option value="outline">Outline</option>
        </Select>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="theme-cover-style">Cover image</Label>
        <Select
          id="theme-cover-style"
          value={theme.coverStyle ?? "inset"}
          onChange={(event) => dispatch(updateTheme({
            coverStyle: event.currentTarget.value as Theme["coverStyle"],
          }))}
        >
          <option value="inset">Inset</option>
          <option value="full">Full bleed</option>
        </Select>
        <p className="text-xs text-muted">How welcome, page and thank-you cover images sit on the page.</p>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="theme-progress-style">Progress style</Label>
        <Select
          id="theme-progress-style"
          value={theme.progressStyle ?? "bar"}
          onChange={(event) => dispatch(updateTheme({
            progressStyle: event.currentTarget.value as Theme["progressStyle"],
          }))}
        >
          <option value="bar">Bar</option>
          <option value="steps">Steps</option>
          <option value="time">Time</option>
          <option value="none">None</option>
        </Select>
      </div>

      <CssEditor
        value={def.theme.customCss}
        report={cssReport}
        onCommit={(customCss) => dispatch(updateTheme({ customCss }))}
      />

      <Button type="button" className="w-full" onClick={() => setDialogOpen(true)}>
        Save as preset…
      </Button>

      <Dialog open={dialogOpen} onOpenChange={(open) => {
        setDialogOpen(open);
        if (!open) setDialogError(null);
      }}>
        <DialogContent>
          <DialogTitle>Save theme preset</DialogTitle>
          <DialogDescription className="mt-1">
            Save the current theme for every form builder on this instance.
          </DialogDescription>
          <form
            className="mt-4 space-y-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              submitPreset();
            }}
          >
            <Label htmlFor="theme-preset-name">Preset name</Label>
            <Input
              id="theme-preset-name"
              value={presetName}
              maxLength={120}
              autoFocus
              {...issueProps("theme-preset-name", dialogError ? [dialogError] : [])}
              onChange={(event) => {
                setPresetName(event.currentTarget.value);
                setDialogError(null);
              }}
            />
            <InlineIssues inputId="theme-preset-name" issues={dialogError ? [dialogError] : []} />
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="ghost" disabled={savePending}>Cancel</Button>
              </DialogClose>
              <Button type="submit" variant="primary" loading={savePending} loadingLabel="Saving…">Save preset</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
