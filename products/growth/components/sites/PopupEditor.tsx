"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Checkbox, Switch, RadioGroup } from "@/packages/brand/react/Choice";
import { CodeBlock } from "@/packages/brand/react/CodeBlock";
import { Button, Select } from "@/packages/brand/react/controls";
import { CopyButton } from "@/packages/brand/react/copy";
import { Drawer, DrawerHeader } from "@/packages/brand/react/Dialog";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field, FormActions, FormSection } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input, NumberInput, Textarea } from "@/packages/brand/react/inputs";
import { ListEditor } from "@/packages/brand/react/ListEditor";
import { Alert } from "@/packages/brand/react/Notice";
import { BrowserWindow } from "@/packages/brand/react/PreviewFrame";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { ImageLibrary, type LibraryImage } from "@/components/email-editor/Palette";
import { InLink } from "@/components/results/revenue/InLink";
import type { SiteConfig } from "@/lib/sites/config";
import { popupConfig, privacySentence, type PopupInput, type SitePopup } from "@/lib/sites/popup-rules";
import { POPUP_LIMITS, SITE_POPUP_COPY } from "@/lib/sites/words";
import { popupPreviewDoc } from "./popup-preview";
import "./sites.css";
import "@/components/pages/pages.css";

export interface PopupPieceOption {
  /** `form:<id>` or `guide:<id>`. */
  value: string;
  label: string;
  kind: "form" | "guide";
  key: string;
}

function inputOf(p: SitePopup): PopupInput {
  return {
    form_id: p.piece?.kind === "form" ? p.piece.id : "",
    guide_id: p.piece?.kind === "guide" ? p.piece.id : "",
    heading: p.heading,
    line: p.line,
    image: p.image,
    opens: p.opens,
    seconds: p.seconds,
    percent: p.percent,
    where: p.where,
    paths: p.paths,
    devices: p.devices,
    remember: p.remember,
    days: p.days,
    remember_after_yes: p.rememberAfterYes,
  };
}

const PREVIEW = { desktop: { width: 1024, height: 720 }, phone: { width: 390, height: 680 } } as const;

/**
 * Cropped round its middle, where the dialog opens, and shrunk only as far as the dialog needs, so its
 * words stay readable. A phone's pop-up is a bar at its foot: the crop keeps the foot.
 */
const PREVIEW_CROP_HEIGHT = 560;
const PREVIEW_DIALOG_WIDTH = 600;
function useCrop(width: number, height: number, foot: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [column, setColumn] = useState(width);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setColumn(el.clientWidth);
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, [width]);
  const scale = Math.min(1, column / Math.min(width, PREVIEW_DIALOG_WIDTH));
  const tall = height * scale;
  const shown = Math.min(tall, PREVIEW_CROP_HEIGHT);
  return { ref, scale, height: Math.round(shown), x: Math.max(0, (width * scale - column) / 2), y: foot ? tall - shown : Math.max(0, (tall - shown) / 2) };
}

const clamp = (v: string, [min, max]: readonly [number, number], fallback: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

/**
 * Turning it on carries the pop-up as this page drew it, so what opens on the website is what the person
 * saw. Anyone who can use the app may change it.
 */
export function PopupEditor({
  popup,
  on,
  waiting,
  options,
  base,
  images: initialImages,
  loader,
  siteHost,
  scriptHost,
  company,
  tracked,
  readOnly,
  save,
  turnOn,
  turnOff,
}: {
  popup: SitePopup;
  on: boolean;
  /** A tool's ask to turn it on waits for a person. */
  waiting: boolean;
  options: PopupPieceOption[];
  /** Without the pop-up: the preview adds what is being edited. */
  base: Omit<SiteConfig, "popup">;
  images: LibraryImage[];
  loader: string;
  siteHost: string;
  scriptHost: string;
  company: string;
  /** A live tracked site counts on one of the site's addresses: the same line counts visits too. */
  tracked: boolean;
  readOnly: boolean;
  save: (input: PopupInput) => Promise<ActionState>;
  turnOn: () => Promise<ActionState>;
  turnOff: () => Promise<ActionState>;
}) {
  const [d, setD] = useState<SitePopup>(popup);
  const [busy, setBusy] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [picking, setPicking] = useState(false);
  const [images, setImages] = useState(initialImages);
  const [device, setDevice] = useState<"desktop" | "phone">("desktop");
  const size = PREVIEW[device];
  const fit = useCrop(size.width, size.height, device === "phone");
  const set = <K extends keyof SitePopup>(k: K, v: SitePopup[K]) => setD((x) => ({ ...x, [k]: v }));
  const dirty = JSON.stringify(d) !== JSON.stringify(popup);
  const chosen = d.piece ? `${d.piece.kind}:${d.piece.id}` : "";
  const option = options.find((o) => o.value === chosen) ?? null;
  const sentence = privacySentence({ company, siteHost, scriptHost, days: d.remember === "days" ? d.days : null, afterYes: d.rememberAfterYes, tracked });

  // The preview follows the editing a moment behind, so the frame is not rebuilt on every key.
  const config = useMemo(() => ({ ...base, popup: option ? popupConfig(d, option.kind, option.key, null) : null }), [base, d, option]);
  const [doc, setDoc] = useState(() => popupPreviewDoc(config, loader, { page: siteHost, button: "Sign up" }));
  useEffect(() => {
    const t = setTimeout(() => setDoc(popupPreviewDoc(config, loader, { page: siteHost, button: "Sign up" })), 350);
    return () => clearTimeout(t);
  }, [config, loader, siteHost]);

  const run = async (act: () => Promise<ActionState>, then: (s: boolean) => void) => {
    then(true);
    try {
      const done = await answerOf(act());
      if (done.error) toastError("Not saved", done.error);
      else toast(done.notice ?? "Saved.", { tone: "success" });
    } finally {
      then(false);
    }
  };

  return (
    <section id="popup" className="growth-stack" aria-labelledby="growth-popup-head">
      <SectionHead
        id="growth-popup-head"
        title="Pop-up"
        aside="One of what this site shows, offered once a visit: a dialog on wide screens, a bar at the foot of a phone's. Never in the first 5 seconds, never over another dialog, always with a plain No thanks."
        actions={
          <Switch
            label="Open it on the website"
            labelPosition="left"
            checked={on}
            readOnly={switching}
            disabled={readOnly || dirty || (!on && waiting)}
            aria-describedby={dirty ? "growth-popup-unsaved" : undefined}
            onCheckedChange={(next) => run(next ? turnOn : turnOff, setSwitching)}
          />
        }
      />
      <div className="growth-popup">
          <div className="growth-popup-form growth-stack">
            {dirty ? (
              <p id="growth-popup-unsaved" className="growth-muted">
                Save your changes before you turn it on or off.
              </p>
            ) : null}
            <FormSection stacked title="What it offers" description="One of the forms and guides this site shows, with its own heading and line. The button and the consent wording are the form's or guide's own.">
              <Field label="Offers" required hint={options.length ? undefined : "Choose what the site shows first, under What it shows."}>
                <Select
                  value={chosen}
                  disabled={readOnly || options.length === 0}
                  onChange={(e) => {
                    const [kind, id] = e.currentTarget.value.split(":") as ["form" | "guide", string];
                    set("piece", id ? { kind, id } : null);
                  }}
                >
                  <option value="">Choose a form or a guide</option>
                  {options.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label} ({o.kind === "form" ? "sign-up form" : "guide"})
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Heading" required>
                <Input value={d.heading} onValueChange={(v) => set("heading", v)} maxLength={POPUP_LIMITS.heading} readOnly={readOnly} />
              </Field>
              <Field label="Line" optional>
                <Textarea value={d.line} onValueChange={(v) => set("line", v)} maxLength={POPUP_LIMITS.line} rows={2} autoGrow showCount readOnly={readOnly} />
              </Field>
              <Field label="Picture" optional hint="From your image library, above the heading.">
                <div className="growth-guide-cover">
                  {d.image ? <img className="growth-popup-thumb" src={d.image} alt="" /> : null}
                  <Button type="button" size="sm" disabled={readOnly} onClick={() => setPicking(true)}>
                    <Icon name="image" /> {d.image ? "Change the picture" : "Choose a picture"}
                  </Button>
                  {d.image ? (
                    <Button type="button" size="sm" variant="ghost" disabled={readOnly} onClick={() => set("image", "")}>
                      Remove
                    </Button>
                  ) : null}
                </div>
              </Field>
            </FormSection>

            <FormSection stacked title="When it opens" description="Never in the first 5 seconds, never while another dialog is open on the page, and never twice in a visit.">
              <RadioGroup
                label="Opens"
                value={d.opens}
                disabled={readOnly}
                onValueChange={(v) => set("opens", v as SitePopup["opens"])}
                options={[
                  { value: "delay", label: "After some seconds on a page" },
                  { value: "scroll", label: "After some of the page is scrolled" },
                  { value: "exit", label: "When the pointer leaves the window", description: "Wide screens only: a phone has no pointer to leave." },
                  { value: "button", label: "Only from a button on your page" },
                ]}
              />
              {d.opens === "delay" ? (
                <Field label="Seconds on a page" hint={`${POPUP_LIMITS.seconds[0]} to ${POPUP_LIMITS.seconds[1]}.`}>
                  <NumberInput value={String(d.seconds)} min={POPUP_LIMITS.seconds[0]} max={POPUP_LIMITS.seconds[1]} readOnly={readOnly} onValueChange={(v) => set("seconds", clamp(v, POPUP_LIMITS.seconds, d.seconds))} />
                </Field>
              ) : null}
              {d.opens === "scroll" ? (
                <Field label="Per cent of the page" hint={`${POPUP_LIMITS.percent[0]} to ${POPUP_LIMITS.percent[1]}.`}>
                  <NumberInput value={String(d.percent)} min={POPUP_LIMITS.percent[0]} max={POPUP_LIMITS.percent[1]} readOnly={readOnly} onValueChange={(v) => set("percent", clamp(v, POPUP_LIMITS.percent, d.percent))} />
                </Field>
              ) : null}
              <CodeBlock label="A button anywhere that opens it" language="html" code={`<button type="button" data-signup-open>Sign up</button>`} wrap />
            </FormSection>

            <FormSection stacked title="Where it opens" description="Matched in your visitor's browser: we never learn which page they read.">
              <RadioGroup
                label="Pages"
                value={d.where}
                disabled={readOnly}
                onValueChange={(v) => set("where", v as SitePopup["where"])}
                options={[
                  { value: "all", label: "Every page" },
                  { value: "only", label: "Only pages whose address starts with" },
                  { value: "except", label: "Every page except those starting with" },
                ]}
              />
              {d.where !== "all" ? <ListEditor label="Paths" value={d.paths} onValueChange={(v) => set("paths", v)} max={POPUP_LIMITS.paths} addLabel="Add a path" placeholder="/blog" readOnly={readOnly} /> : null}
              <RadioGroup
                label="Screens"
                value={d.devices}
                disabled={readOnly}
                onValueChange={(v) => set("devices", v as SitePopup["devices"])}
                options={[
                  { value: "all", label: "Every screen", description: "On a phone, a bar at the foot of the screen, never over the page." },
                  { value: "wide", label: "Wide screens only" },
                ]}
              />
            </FormSection>

            <FormSection stacked title="Remembering" description="How long a visitor who closed or answered it is left alone.">
              <RadioGroup
                label="Remembered"
                value={d.remember}
                disabled={readOnly}
                onValueChange={(v) => set("remember", v as SitePopup["remember"])}
                options={[
                  { value: "visit", label: "For the visit", description: SITE_POPUP_COPY.visit },
                  { value: "days", label: "For some days", description: SITE_POPUP_COPY.days },
                ]}
              />
              {d.remember === "days" ? (
                <>
                  <Field label="Days" hint={`${POPUP_LIMITS.days[0]} to ${POPUP_LIMITS.days[1]}.`}>
                    <NumberInput value={String(d.days)} min={POPUP_LIMITS.days[0]} max={POPUP_LIMITS.days[1]} readOnly={readOnly} onValueChange={(v) => set("days", clamp(v, POPUP_LIMITS.days, d.days))} />
                  </Field>
                  <Checkbox
                    label="Remember a closed pop-up only after the consent banner's yes"
                    description={SITE_POPUP_COPY.afterYes}
                    checked={d.rememberAfterYes}
                    disabled={readOnly}
                    onCheckedChange={(v) => set("rememberAfterYes", v === true)}
                  />
                  {d.rememberAfterYes ? <CodeBlock label="The line your consent banner runs when a visitor agrees" language="js" code={SITE_POPUP_COPY.call} wrap /> : null}
                  <CodeBlock label="The line your consent banner runs when a visitor says no" language="js" code={SITE_POPUP_COPY.callNo} wrap />
                  <p className="growth-muted">{SITE_POPUP_COPY.callWhen}</p>
                </>
              ) : null}
              <div className="growth-stack-tight">
                <h3 className="growth-popup-sub">For your privacy notice</h3>
                <p className="growth-popup-sentence">{sentence}</p>
                {tracked ? (
                  <p className="growth-muted">
                    {SITE_POPUP_COPY.trackedToo} <InLink href="/settings/tracking#card">Words for your privacy notice</InLink>
                  </p>
                ) : null}
                <div className="growth-actions">
                  <CopyButton value={sentence} label="Copy the sentence" />
                  <span className="growth-muted">{SITE_POPUP_COPY.notLegal}</span>
                </div>
              </div>
            </FormSection>

            {readOnly ? null : (
              <FormActions>
                <Button
                  variant={dirty ? "primary" : "secondary"}
                  disabled={!dirty}
                  loading={busy}
                  loadingLabel="Saving…"
                  onClick={() => run(() => save(inputOf(d)), setBusy)}
                >
                  Save the pop-up
                </Button>
              </FormActions>
            )}
          </div>

          <aside className="growth-form-preview growth-popup-preview" aria-label="Preview">
            <div className="growth-form-preview-bar">
              <span className="growth-muted">{dirty ? "As a visitor would see it, not saved yet" : on ? "As a visitor sees it" : "As a visitor would see it: it is off"}</span>
              <Segmented
                label="Preview on"
                size="sm"
                value={device}
                onValueChange={(v) => setDevice(v as "desktop" | "phone")}
                options={[
                  { value: "desktop", label: "Desktop", icon: <Icon name="monitor" /> },
                  { value: "phone", label: "Phone", icon: <Icon name="smartphone" /> },
                ]}
              />
            </div>
            {option ? (
              <div className="growth-popup-stage" data-device={device}>
                <BrowserWindow
                  className="growth-popup-window"
                  address={
                    <>
                      <Icon name="globe" />
                      {siteHost}
                    </>
                  }
                >
                  <div className="growth-popup-viewport" ref={fit.ref} style={{ blockSize: fit.height }}>
                    <iframe
                      key={device}
                      className="growth-popup-frame"
                      title={`The pop-up as a visitor sees it, ${device === "phone" ? "on a phone" : "on a desktop"}`}
                      srcDoc={doc}
                      sandbox="allow-scripts"
                      referrerPolicy="no-referrer"
                      style={{ inlineSize: size.width, blockSize: size.height, transform: `translate(${-fit.x}px, ${-fit.y}px) scale(${fit.scale})` }}
                    />
                  </div>
                </BrowserWindow>
              </div>
            ) : (
              <Alert tone="info">Choose what it offers, and it opens here as your visitors will see it.</Alert>
            )}
          </aside>
      </div>

      <Drawer open={picking} onClose={() => setPicking(false)} size="md">
        <DrawerHeader title="The pop-up's picture" subtitle="Choose a picture, or upload one." closeLabel="Close" />
        <div className="growth-sheet-body">
          <ImageLibrary
            images={images}
            target="Pressing a picture puts it above the pop-up's heading."
            onUploaded={(image) => setImages((list) => [image, ...list])}
            onPick={(image) => {
              set("image", image.src);
              setPicking(false);
            }}
          />
        </div>
      </Drawer>
    </section>
  );
}
