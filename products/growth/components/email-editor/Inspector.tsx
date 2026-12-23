"use client";

import NextLink from "next/link";
import type { ReactNode } from "react";
import { OptionList } from "@/packages/brand/react/Builder";
import { Switch } from "@/packages/brand/react/Choice";
import { Button } from "@/packages/brand/react/controls";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { Link } from "@/packages/brand/react/Link";
import { BLOCK_KINDS, BLOCK_LABEL, COLUMN_KINDS, LIMITS, WEB_COPY_WORDS, type ColumnChild, type EmailDocument, type EmailSettings, type QuoteBlock } from "@/lib/design/document";
import { feedbackPanels } from "@/components/feedback/inspectors";
import { emailsPanels } from "@/components/emails/HtmlPanel";
import { ConditionsSettings, WhoSeesBlock } from "@/components/emails/Conditions";
import type { Block } from "@/lib/design/document";
import { ACCENTS, accentFill, BACKGROUNDS, WIDTH_LABELS, WIDTHS, type AccentId, type BackgroundId } from "@/lib/design/palette";
import { findBlock, insertInColumn, updateBlock, type AnyBlock } from "./editor-state";
import { InspectorHead } from "@/components/inspector/parts";
import { BLOCK_ICONS } from "./Palette";

export interface Details {
  name: string;
  description?: string;
  subject?: string;
}

export type BlockPanel = (props: { block: AnyBlock; doc: EmailDocument; set: (patch: Partial<AnyBlock>, key?: string) => void; onChange: (doc: EmailDocument, key?: string) => void }) => ReactNode;
export type BlockPanels = Readonly<Record<string, BlockPanel>>;

/** Looked up before the kinds drawn below. */
const BLOCK_PANELS: BlockPanels = { ...feedbackPanels, ...emailsPanels };

const WIDTH_CHOICES = [
  { value: "100", label: "Full" },
  { value: "75", label: "3/4" },
  { value: "50", label: "Half" },
  { value: "33", label: "1/3" },
];
const ALIGN = [
  { value: "left", label: "Left" },
  { value: "center", label: "Centre" },
];

export function Inspector({
  doc,
  selected,
  onChange,
  onSelect,
  details,
  onDetails,
  companyAccent,
  company,
  hasLogo,
  onChooseImage,
  quoteAside,
  subjectAside,
}: {
  doc: EmailDocument;
  selected: string | null;
  onChange: (doc: EmailDocument, key?: string) => void;
  onSelect: (id: string | null) => void;
  details?: Details;
  onDetails?: (details: Details) => void;
  companyAccent: string | null;
  company: { name: string; address: string | null };
  hasLogo: boolean;
  onChooseImage: (blockId: string) => void;
  quoteAside?: (block: QuoteBlock) => ReactNode;
  subjectAside?: ReactNode;
}) {
  const settings = (patch: Partial<EmailSettings>, key?: string) => onChange({ ...doc, settings: { ...doc.settings, ...patch } }, key);
  // A button, so a keyboard reaches the whole email's settings too (tabbing through the canvas chooses
  // each block on the way).
  const back = (
    <Button
      type="button"
      size="xs"
      variant="ghost"
      onClick={() => {
        onSelect(null);
        // The button goes with the block's settings: focus moves on to the email's first field, so a keyboard
        // carries on.
        requestAnimationFrame(() => document.querySelector<HTMLElement>(".growth-email-settings input, .growth-email-settings textarea")?.focus());
      }}
    >
      <Icon name="sliders-horizontal" /> Email settings
    </Button>
  );
  if (selected === "footer") {
    return (
      <div className="growth-stack">
        <FooterSettings back={back} doc={doc} company={company} onSettings={settings} />
      </div>
    );
  }
  const found = findBlock(doc, selected);
  if (!found) {
    return <EmailSettingsPanel doc={doc} details={details} onDetails={onDetails} onSettings={settings} onChange={onChange} companyAccent={companyAccent} hasLogo={hasLogo} subjectAside={subjectAside} />;
  }
  const b = found.block;
  const set = (patch: Partial<AnyBlock>, key?: string) => onChange(updateBlock(doc, b.id, (old) => ({ ...old, ...patch }) as AnyBlock), key);
  const about = BLOCK_KINDS.find((k) => k.type === b.type)?.about;
  const Panel = Object.hasOwn(BLOCK_PANELS, b.type) ? BLOCK_PANELS[b.type] : undefined;
  return (
    <div className="growth-stack">
      <InspectorHead icon={BLOCK_ICONS[b.type]} kicker={found.parent ? "Block, in a column" : "Block"} title={BLOCK_LABEL[b.type]} aside={back} />
      {about ? <p className="growth-muted growth-inspector-about">{about}</p> : null}
      {Panel ? <Panel block={b} doc={doc} set={set} onChange={onChange} /> : null}
      {(b.type === "text" || b.type === "heading") && (
        <Field label="Alignment">
          <Segmented label="Alignment" size="sm" value={b.align} onValueChange={(v) => set({ align: v as "left" | "center" })} options={ALIGN.map(({ value, label }) => ({ value, label }))} />
        </Field>
      )}
      {b.type === "heading" && (
        <Field label="Size">
          <Segmented label="Size" size="sm" value={String(b.level)} onValueChange={(v) => set({ level: Number(v) as 1 | 2 })} options={[{ value: "1", label: "Large" }, { value: "2", label: "Small" }]} />
        </Field>
      )}
      {b.type === "text" && <p className="growth-muted">Format the words with the bar above the email, or select them for the marks beside the selection. Insert a merge field from the same bar.</p>}
      {b.type === "image" && (
        <>
          <div className="growth-inspector-picture">
            {b.src ? <span className="growth-muted">The picture is chosen.</span> : <span className="growth-muted">No picture yet.</span>}
            <Button type="button" size="sm" onClick={() => onChooseImage(b.id)}>
              <Icon name="image" />
              {b.src ? "Change the picture" : "Choose a picture"}
            </Button>
          </div>
          <Field label="Alt text" required hint="What the picture shows, for a reader who never sees it: a screen reader reads it aloud, and a mail app with images off shows it.">
            <Textarea value={b.alt} maxLength={LIMITS.alt} rows={2} autoGrow onValueChange={(v) => set({ alt: v }, `alt:${b.id}`)} />
          </Field>
          <Field label="Link" optional hint="Where pressing the picture goes: https://, mailto: or tel:.">
            <Input value={b.href} inputMode="url" placeholder="https://" onValueChange={(v) => set({ href: v.trim() }, `href:${b.id}`)} />
          </Field>
          <Field label="Width">
            <Segmented label="Width" size="sm" value={String(b.width)} onValueChange={(v) => set({ width: Number(v) as 100 })} options={WIDTH_CHOICES} />
          </Field>
          {b.width < 100 && (
            <Field label="Alignment">
              <Segmented label="Image alignment" size="sm" value={b.align} onValueChange={(v) => set({ align: v as "left" | "center" })} options={ALIGN.map(({ value, label }) => ({ value, label }))} />
            </Field>
          )}
        </>
      )}
      {b.type === "button" && (
        <>
          <Field label="Label" required hint="The words on the button: what happens when it is pressed.">
            <Input value={b.label} maxLength={LIMITS.label} onValueChange={(v) => set({ label: v }, `label:${b.id}`)} />
          </Field>
          <Field label="Link" required hint="The page it opens: https://, mailto: or tel:.">
            <Input value={b.href} inputMode="url" placeholder="https://" onValueChange={(v) => set({ href: v.trim() }, `href:${b.id}`)} />
          </Field>
          <Field label="Alignment">
            <Segmented label="Button alignment" size="sm" value={b.align} onValueChange={(v) => set({ align: v as "left" | "center" | "right" })} options={[...ALIGN.map(({ value, label }) => ({ value, label })), { value: "right", label: "Right" }]} />
          </Field>
        </>
      )}
      {b.type === "spacer" && (
        <Field label="Room">
          <Segmented label="Room" size="sm" value={b.size} onValueChange={(v) => set({ size: v as "medium" })} options={[{ value: "small", label: "Small" }, { value: "medium", label: "Medium" }, { value: "large", label: "Large" }]} />
        </Field>
      )}
      {b.type === "divider" && <p className="growth-muted">A thin line in the email's border colour. Nothing to set.</p>}
      {b.type === "quote" && (
        <>
          <Field label="Who said it" optional hint="Their name, and where they are from if it helps.">
            <Input value={b.attribution} maxLength={LIMITS.attribution} onValueChange={(v) => set({ attribution: v }, `by:${b.id}`)} />
          </Field>
          {quoteAside ? quoteAside(b) : null}
        </>
      )}
      {b.type === "columns" && (
        <div className="growth-stack">
          {([0, 1] as const).map((column) => (
            <Field key={column} label={column === 0 ? "First column" : "Second column"} hint={`${b.columns[column].blocks.length} of ${LIMITS.columnBlocks} blocks.`}>
              <div className="growth-actions">
                {COLUMN_KINDS.map((type) => (
                  <Button
                    key={type}
                    type="button"
                    size="sm"
                    disabled={b.columns[column].blocks.length >= LIMITS.columnBlocks}
                    onClick={() => {
                      const done = insertInColumn(doc, b.id, column, type as ColumnChild["type"]);
                      onChange(done.doc);
                      onSelect(done.id);
                    }}
                  >
                    <Icon name="plus" />
                    {BLOCK_LABEL[type]}
                  </Button>
                ))}
              </div>
            </Field>
          ))}
        </div>
      )}
      {!found.parent ? <WhoSeesBlock block={b as Block} doc={doc} onChange={onChange} /> : null}
      {found.parent ? (
        <Button type="button" variant="ghost" size="sm" onClick={() => onSelect(found.parent!.id)}>
          <Icon name="columns-2" />
          Select the two columns
        </Button>
      ) : null}
    </div>
  );
}

function EmailSettingsPanel({
  doc,
  details,
  onDetails,
  onSettings,
  onChange,
  companyAccent,
  hasLogo,
  subjectAside,
}: {
  doc: EmailDocument;
  details?: Details;
  onDetails?: (details: Details) => void;
  onSettings: (patch: Partial<EmailSettings>, key?: string) => void;
  onChange: (doc: EmailDocument, key?: string) => void;
  companyAccent: string | null;
  hasLogo: boolean;
  subjectAside?: ReactNode;
}) {
  const s = doc.settings;
  return (
    <div className="growth-stack growth-email-settings">
      <InspectorHead icon="mail" tone="accent" kicker="The email" title={details?.name.trim() || "Email settings"} />
      <p className="growth-muted growth-inspector-about">Select a block to change it. These settings are for the whole email.</p>
      {details && onDetails ? (
        <>
          <Field label="Name" required>
            <Input value={details.name} maxLength={120} onValueChange={(v) => onDetails({ ...details, name: v })} />
          </Field>
          {details.subject !== undefined ? (
            <Field label="Subject" required hint="The first thing a reader sees in their inbox. About 60 characters show.">
              <Input value={details.subject} maxLength={200} onValueChange={(v) => onDetails({ ...details, subject: v })} />
            </Field>
          ) : null}
          {details.subject !== undefined ? subjectAside : null}
          {details.description !== undefined ? (
            <Field label="Description" optional hint="What this template is for, on the Templates page.">
              <Textarea value={details.description} maxLength={300} rows={2} autoGrow onValueChange={(v) => onDetails({ ...details, description: v })} />
            </Field>
          ) : null}
        </>
      ) : null}
      <Field label="Preview line" optional hint="The words an inbox shows beside the subject. Without one, it shows the email's first words.">
        <Input value={s.preheader} maxLength={LIMITS.preheader} onValueChange={(v) => onSettings({ preheader: v }, "preheader")} />
      </Field>
      <Field label="Width">
        <Segmented label="Width" size="sm" value={String(s.width)} onValueChange={(v) => onSettings({ width: Number(v) as 600 })} options={WIDTHS.map((w) => ({ value: String(w), label: WIDTH_LABELS[w] }))} />
      </Field>
      <Field label="Accent" hint={companyAccent ? "Buttons, links and quotes wear it. Your company's colour is the one set in Foxden Admin." : "Buttons, links and quotes wear it."}>
        <OptionList
          label="Accent"
          size="sm"
          value={s.accent}
          onValueChange={(v) => onSettings({ accent: v as AccentId })}
          items={(Object.keys(ACCENTS) as AccentId[]).map((id) => ({
            value: id,
            label: ACCENTS[id].label,
            icon: <span className="growth-swatch" style={{ background: accentFill(id, companyAccent) }} />,
            ...(id === "brand" && !companyAccent ? { hint: "Not set: green" } : {}),
          }))}
        />
      </Field>
      <Field label="Background">
        <Segmented label="Background" size="sm" value={s.background} onValueChange={(v) => onSettings({ background: v as BackgroundId })} options={(Object.keys(BACKGROUNDS) as BackgroundId[]).map((id) => ({ value: id, label: id === "tint" ? "Tinted" : BACKGROUNDS[id].label }))} />
      </Field>
      {hasLogo ? <Switch label="Show the company's logo above the email" checked={s.logo} onCheckedChange={(on) => onSettings({ logo: on })} /> : null}
      <Switch
        label="Show a link to view it in a browser"
        description="A small line at the top. Each reader's link opens their own copy of the email; opening it is not counted."
        checked={s.webCopy?.show ?? false}
        onCheckedChange={(on) => onSettings({ webCopy: { show: on, words: s.webCopy?.words ?? WEB_COPY_WORDS } })}
      />
      {s.webCopy?.show ? (
        <Field label="The link's words">
          <Input value={s.webCopy.words} maxLength={LIMITS.webCopy} onValueChange={(v) => onSettings({ webCopy: { show: true, words: v } }, "webCopy.words")} />
        </Field>
      ) : null}
      <ConditionsSettings doc={doc} onChange={onChange} />
    </div>
  );
}

function FooterSettings({ doc, company, onSettings, back }: { doc: EmailDocument; company: { name: string; address: string | null }; onSettings: (patch: Partial<EmailSettings>, key?: string) => void; back: ReactNode }) {
  const f = doc.settings.footer;
  return (
    <div className="growth-stack">
      <InspectorHead icon="rows-3" kicker="Block" title="Footer" aside={back} />
      <p className="growth-muted growth-inspector-about">Every email ends with this, and it cannot be taken out: your company, its postal address, why the reader gets the email, and a link to unsubscribe.</p>
      <Field label="Why they get this" hint="One plain sentence.">
        <Textarea value={f.why} maxLength={LIMITS.why} rows={2} autoGrow onValueChange={(v) => onSettings({ footer: { ...f, why: v } }, "footer.why")} />
      </Field>
      <Field label="Unsubscribe link's words" hint="The link itself is always there; each reader's own address goes behind it when the email is sent.">
        <Input value={f.unsubscribe} maxLength={LIMITS.unsubscribe} onValueChange={(v) => onSettings({ footer: { ...f, unsubscribe: v } }, "footer.unsubscribe")} />
      </Field>
      <div className="growth-stack-tight">
        <strong>{company.name}</strong>
        {company.address ? (
          company.address.split("\n").map((line) => <span key={line}>{line}</span>)
        ) : (
          <span className="growth-muted">No postal address yet.</span>
        )}
        <Link asChild>
          <NextLink href="/settings/sending#postal-address">{company.address ? "Change the address in Settings, Sending" : "Add it in Settings, Sending"}</NextLink>
        </Link>
      </div>
    </div>
  );
}
