"use client";

import { InspectorHead as SharedHead } from "@/components/inspector/parts";
import NextLink from "next/link";
import type { ReactNode } from "react";
import { PressButton, answerOf } from "@/components/shell/answers";
import { CheckboxGroup, RadioCards, Switch } from "@/packages/brand/react/Choice";
import { Picker } from "@/packages/brand/react/Picker";
import { EmptyState } from "@/packages/brand/react/feedback";
import { SortableList } from "@/packages/brand/react/SortableList";
import { Button, Select } from "@/packages/brand/react/controls";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { Link } from "@/packages/brand/react/Link";
import { Alert, Insight } from "@/packages/brand/react/Notice";
import { MENU_BLOCK_WORDS, PERSONALISE_WORDS } from "@/lib/pages/words";
import { GuideBlockPanel } from "@/components/guides/GuideBlockPanel";
import type { GuideView } from "@/lib/guides/views";
import { PAGE_BLOCK_KINDS, PAGE_BLOCK_LABEL, PAGE_COLUMN_KINDS, PAGE_LIMITS, PAGE_SLOT_KINDS, quoteFieldsOf, type AnyPageBlock, type PageBlockType, type PageDocument, type PageSettings, type QuotableWords } from "@/lib/pages/document";
import type { FormView } from "@/lib/pages/render";
import { findPageBlock, insertInPageColumn, setColumnCount, updatePageBlock } from "./page-state";
import { PAGE_BLOCK_ICONS } from "./PagePalette";
import { FooterSection, LookSection } from "./PageSettings";

const ALIGN = [
  { value: "left", label: "Left" },
  { value: "center", label: "Centre" },
];
const WIDTH_CHOICES = [
  { value: "100", label: "Full" },
  { value: "75", label: "3/4" },
  { value: "50", label: "Half" },
  { value: "33", label: "1/3" },
];

export interface InspectorProps {
  /** The people here, while Arctic is linked. */
  bookingPeople?: ReadonlyArray<{ id: string; name: string }>;
  doc: PageDocument;
  selected: string | null;
  onChange: (doc: PageDocument, key?: string) => void;
  onSelect: (id: string | null) => void;
  /** Live forms of kind growth. */
  forms: readonly FormView[];
  companyAccent: string | null;
  company: { name: string; address: string | null; logoUrl: string | null };
  onChooseImage: (blockId: string) => void;
  onOpenSettings: () => void;
  /** The form, or why not; absent where nothing is saved. */
  onMakeForm?: () => Promise<{ form?: FormView; error?: string }>;
  formHref: (formId: string) => string;
  guides?: readonly GuideView[];
  onMakeGuide?: (name: string) => Promise<{ guide?: GuideView; error?: string }>;
  onGuideFiled?: (id: string) => Promise<void>;
  guideHref?: (guideId: string) => string;
  /** Only words the customer agreed to. */
  quotes?: readonly QuotableWords[];
  images?: ReadonlyArray<{ src: string; name: string }>;
  /** The last 30 days, once it has been live. */
  figures?: { views: number; signups: number; per100: number | null } | null;
  foot?: ReactNode;
  /**
   * For another document made of a page's blocks (a blog post); a page passes none. What its blocks are
   * named from, what the way back says ("The page"), and whether a picture offers its caption.
   */
  kinds?: ReadonlyArray<{ type: PageBlockType; label: string; about: string }>;
  wholeLabel?: string;
  captions?: boolean;
  topics?: ReadonlyArray<{ id: string; name: string }>;
  menuHref?: string;
}

function InspectorHead({ icon, kind, name, action }: { icon: IconName; kind: string; name: string; action?: ReactNode }) {
  return <SharedHead icon={icon} kicker={kind} title={name} aside={action} />;
}

function PictureRow({ src, name, children }: { src: string; name?: string; children: ReactNode }) {
  return (
    <div className="growth-ins-picture">
      {src ? (
        // A picture from this server's image library, shown small beside its file's name; its words are the alt text below.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" />
      ) : (
        <span className="growth-ins-picture-none" aria-hidden="true">
          <Icon name="image" />
        </span>
      )}
      <div className="growth-ins-picture-words">
        <span className="growth-ins-picture-name">{src ? name || "A picture" : "No picture yet"}</span>
        <div className="growth-actions">{children}</div>
      </div>
    </div>
  );
}

/** An address, or a block on this page (`#id`). */
function LinkTarget({ doc, self, value, onChange, label, hint }: { doc: PageDocument; self: string; value: string; onChange: (href: string) => void; label: string; hint: string }) {
  const toBlock = value.startsWith("#");
  const blocks = doc.blocks.filter((b) => b.id !== self);
  return (
    <div className="growth-stack-tight">
      <Field label={label} hint={hint}>
        <Segmented
          label={`${label}: an address or a block on this page`}
          size="sm"
          value={toBlock ? "block" : "address"}
          onValueChange={(v) => onChange(v === "block" ? (blocks[0] ? `#${blocks[0].id}` : "") : "")}
          options={[
            { value: "address", label: "An address" },
            { value: "block", label: "A block on this page" },
          ]}
        />
      </Field>
      {toBlock ? (
        <Field label="The block it scrolls to">
          <Select value={value.slice(1)} onChange={(event) => onChange(`#${event.target.value}`)}>
            {blocks.map((b) => (
              <option key={b.id} value={b.id}>
                {PAGE_BLOCK_LABEL[b.type]} (block {doc.blocks.indexOf(b) + 1})
              </option>
            ))}
          </Select>
        </Field>
      ) : (
        <Field label="Address" optional>
          <Input value={value} inputMode="url" placeholder="https://" onValueChange={(v) => onChange(v.trim())} />
        </Field>
      )}
    </div>
  );
}

export function PageInspector(props: InspectorProps) {
  const { doc, selected, onChange, onSelect } = props;
  const settings = (patch: Partial<PageSettings>, key?: string) => onChange({ ...doc, settings: { ...doc.settings, ...patch } }, key);
  const back = (
    <Button type="button" size="xs" variant="ghost" onClick={() => onSelect(null)}>
      <Icon name="sliders-horizontal" /> {props.wholeLabel ?? "The page"}
    </Button>
  );
  const pictureName = (src: string) => props.images?.find((i) => i.src === src)?.name;
  if (selected === "footer") {
    return (
      <div className="growth-ins">
        <InspectorHead icon="minus" kind="Block" name="Footer" action={back} />
        <section className="growth-ins-sec">
          <FooterSection doc={doc} company={props.company} onSettings={settings} />
        </section>
      </div>
    );
  }
  const found = findPageBlock(doc, selected);
  if (!found) {
    return (
      <div className="growth-ins">
        <InspectorHead icon="file-text" kind="Page" name="The whole page" />
        <p className="growth-muted growth-inspector-about">Select a block to change it. These settings are for the whole page.</p>
        <section className="growth-ins-sec">
          <LookSection doc={doc} companyAccent={props.companyAccent} hasLogo={Boolean(props.company.logoUrl)} onSettings={settings} />
        </section>
        <section className="growth-ins-sec">
          <Button type="button" size="sm" onClick={props.onOpenSettings}>
            <Icon name="settings-2" />
            Address, search and sharing
          </Button>
        </section>
      </div>
    );
  }
  const b = found.block;
  const set = (patch: Partial<AnyPageBlock>, key?: string) => onChange(updatePageBlock(doc, b.id, (old) => ({ ...old, ...patch }) as AnyPageBlock), key);
  const quotes = props.quotes ?? [];
  const kind = (props.kinds ?? PAGE_BLOCK_KINDS).find((k) => k.type === b.type);
  const about = kind?.about;
  return (
    <div className="growth-ins">
      <InspectorHead icon={PAGE_BLOCK_ICONS[b.type]} kind={found.parent ? "Block, in a column" : "Block"} name={kind?.label ?? PAGE_BLOCK_LABEL[b.type]} action={back} />
      {about ? <p className="growth-muted growth-inspector-about">{about}</p> : null}
      {b.type === "hero" && (
        <>
          <section className="growth-ins-sec" aria-label="Picture">
            <PictureRow src={b.image.src} name={pictureName(b.image.src)}>
              <Button type="button" size="xs" variant="ghost" onClick={() => props.onChooseImage(b.id)}>
                <Icon name="image" />
                {b.image.src ? "Change it" : "Choose a picture"}
              </Button>
              {b.image.src ? (
                <Button type="button" size="xs" variant="ghost" onClick={() => set({ image: { src: "", alt: "" } })}>
                  Take it out
                </Button>
              ) : null}
            </PictureRow>
            {b.image.src ? (
              <Field label="Alt text" required hint="What the picture shows, for a visitor who never sees it.">
                <Textarea value={b.image.alt} maxLength={PAGE_LIMITS.alt} rows={2} autoGrow onValueChange={(v) => set({ image: { ...b.image, alt: v } }, `hero.alt:${b.id}`)} />
              </Field>
            ) : null}
          </section>
          <section className="growth-ins-sec" aria-label="Words">
          <Field label="Heading" required hint="The first thing a visitor reads. You can also type it on the page.">
            <Input value={b.heading} maxLength={PAGE_LIMITS.heroHeading} onValueChange={(v) => set({ heading: v }, `hero.heading:${b.id}`)} />
          </Field>
          <Field label="Words under it" optional>
            <Textarea value={b.text} maxLength={PAGE_LIMITS.heroText} rows={3} autoGrow onValueChange={(v) => set({ text: v.replace(/\s*\n\s*/g, " ") }, `hero.text:${b.id}`)} />
          </Field>
          <Field label="Button" optional hint="One action. Leave it empty for none.">
            <Input value={b.button.label} maxLength={PAGE_LIMITS.label} placeholder="Save your place" onValueChange={(v) => set({ button: { ...b.button, label: v } }, `hero.label:${b.id}`)} />
          </Field>
          {b.button.label ? <LinkTarget doc={doc} self={b.id} value={b.button.href} label="Where the button goes" hint="A web page, or a block on this page such as the sign-up form." onChange={(href) => set({ button: { ...b.button, href } }, `hero.href:${b.id}`)} /> : null}
          </section>
          <section className="growth-ins-sec" aria-label="Layout">
            <Field label="Picture" hint={b.layout === "behind" ? "The picture fills the band, darkened under the words." : b.layout === "below" ? "The picture sits under the words." : "The picture sits beside the words; on a phone, under them."}>
              <Segmented label="Where the picture goes" size="sm" value={b.layout} onValueChange={(v) => set({ layout: v as typeof b.layout })} options={[{ value: "beside", label: "Beside" }, { value: "below", label: "Below" }, { value: "behind", label: "Behind" }]} />
            </Field>
            <Field label="Band">
              <Segmented label="Band" size="sm" value={b.band} onValueChange={(v) => set({ band: v as typeof b.band })} options={[{ value: "accent", label: "Colour" }, { value: "tint", label: "Tint" }, { value: "plain", label: "Plain" }]} />
            </Field>
          </section>
        </>
      )}
      {(b.type === "text" || b.type === "heading") && (
        <Field label="Alignment">
          <Segmented label="Alignment" size="sm" value={b.align} onValueChange={(v) => set({ align: v as "left" | "center" })} options={ALIGN} />
        </Field>
      )}
      {b.type === "heading" && (
        <Field label="Size">
          <Segmented label="Size" size="sm" value={String(b.level)} onValueChange={(v) => set({ level: Number(v) as 1 | 2 })} options={[{ value: "1", label: "Large" }, { value: "2", label: "Small" }]} />
        </Field>
      )}
      {b.type === "text" && <p className="growth-muted">Format the words with the bar above the page: bold, italic, underline, lists and links.</p>}
      {b.type === "image" && (
        <>
          <PictureRow src={b.src} name={pictureName(b.src)}>
            <Button type="button" size="xs" variant="ghost" onClick={() => props.onChooseImage(b.id)}>
              <Icon name="image" />
              {b.src ? "Change the picture" : "Choose a picture"}
            </Button>
          </PictureRow>
          <Field label="Alt text" required hint="What the picture shows, for a visitor who never sees it: a screen reader reads it aloud.">
            <Textarea value={b.alt} maxLength={PAGE_LIMITS.alt} rows={2} autoGrow onValueChange={(v) => set({ alt: v }, `alt:${b.id}`)} />
          </Field>
          {props.captions ? (
            <Field label="Caption" optional hint="A line under the picture that every reader sees: what it shows, or whose it is.">
              <Textarea value={b.caption ?? ""} maxLength={PAGE_LIMITS.caption} rows={2} autoGrow onValueChange={(v) => set({ caption: v.replace(/\s*\n\s*/g, " ") || undefined }, `caption:${b.id}`)} />
            </Field>
          ) : null}
          <LinkTarget doc={doc} self={b.id} value={b.href} label="Link" hint="Where pressing the picture goes, if anywhere." onChange={(href) => set({ href }, `href:${b.id}`)} />
          <Field label="Width" hint="On a phone, a picture takes the width of the screen.">
            <Segmented label="Width" size="sm" value={String(b.width)} onValueChange={(v) => set({ width: Number(v) as 100 })} options={WIDTH_CHOICES} />
          </Field>
          {b.width < 100 && (
            <Field label="Alignment">
              <Segmented label="Image alignment" size="sm" value={b.align} onValueChange={(v) => set({ align: v as "left" | "center" })} options={ALIGN} />
            </Field>
          )}
        </>
      )}
      {b.type === "button" && (
        <>
          <Field label="Label" required hint="The words on the button: what happens when it is pressed.">
            <Input value={b.label} maxLength={PAGE_LIMITS.label} onValueChange={(v) => set({ label: v }, `label:${b.id}`)} />
          </Field>
          <LinkTarget doc={doc} self={b.id} value={b.href} label="Where it goes" hint="A web page, an email address, a phone number, or a block on this page." onChange={(href) => set({ href }, `href:${b.id}`)} />
          <Field label="Alignment" hint="On a phone, a button takes the width of the screen.">
            <Segmented label="Button alignment" size="sm" value={b.align} onValueChange={(v) => set({ align: v as "left" | "center" | "right" })} options={[...ALIGN, { value: "right", label: "Right" }]} />
          </Field>
        </>
      )}
      {b.type === "form" && <FormSettings block={b} {...props} set={set} />}
      {b.type === "guide" && (
        <GuideBlockPanel block={b} guides={props.guides ?? []} set={set} onMakeGuide={props.onMakeGuide} onGuideFiled={props.onGuideFiled} guideHref={props.guideHref ?? ((id) => `/guides/${id}`)} />
      )}
      {b.type === "booking" && (
        <>
          <Field label="Whose booking page" required hint="The button opens this person's booking page. A meeting booked from it is counted for this page.">
            <Select value={b.userId} onChange={(event) => set({ userId: event.target.value })}>
              <option value="">Choose a person</option>
              {/* A person chosen earlier who is no longer offered stays listed, so the block says who it names. */}
              {b.userId && !props.bookingPeople?.some((p) => p.id === b.userId) ? <option value={b.userId}>Someone no longer here</option> : null}
              {(props.bookingPeople ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Label" required hint="The words on the button.">
            <Input value={b.label} maxLength={PAGE_LIMITS.label} onValueChange={(v) => set({ label: v }, `label:${b.id}`)} />
          </Field>
          <Field label="Alignment" hint="On a phone, a button takes the width of the screen.">
            <Segmented label="Button alignment" size="sm" value={b.align} onValueChange={(v) => set({ align: v as "left" | "center" | "right" })} options={[...ALIGN, { value: "right", label: "Right" }]} />
          </Field>
        </>
      )}
      {b.type === "pampas_form" && (
        <>
          <Field label="The form's share link" required hint="From the form's Share page in Forms, such as https://forms.example.com/f/abc123.">
            <Input value={b.url} inputMode="url" placeholder="https://" onValueChange={(v) => set({ url: v.trim() }, `pampas.url:${b.id}`)} />
          </Field>
          <Field label="What the form is" required hint="Read aloud to a visitor who uses a screen reader: Register for the open day.">
            <Input value={b.title} maxLength={PAGE_LIMITS.frameTitle} onValueChange={(v) => set({ title: v }, `pampas.title:${b.id}`)} />
          </Field>
          <Field label="Height">
            <Segmented label="Height" size="sm" value={String(b.height)} onValueChange={(v) => set({ height: Number(v) as 720 })} options={[{ value: "560", label: "Short" }, { value: "720", label: "Medium" }, { value: "960", label: "Tall" }]} />
          </Field>
          <p className="growth-muted">A form shows only on the sites its Share page allows: add this page's address there.</p>
        </>
      )}
      {b.type === "spacer" && (
        <Field label="Room">
          <Segmented label="Room" size="sm" value={b.size} onValueChange={(v) => set({ size: v as "medium" })} options={[{ value: "small", label: "Small" }, { value: "medium", label: "Medium" }, { value: "large", label: "Large" }]} />
        </Field>
      )}
      {b.type === "divider" && <p className="growth-muted">A thin line in the page's border colour. Nothing to set.</p>}
      {b.type === "quote" && (
        <>
          <Field label="Whose words" hint="A customer's words they agreed to, from Reviews, or words of your own.">
            <Select
              value={b.testimonialId ?? ""}
              onChange={(event) => {
                const t = quotes.find((q) => q.id === event.target.value);
                set(t ? quoteFieldsOf(t) : { testimonialId: undefined });
              }}
            >
              <option value="">Words of your own</option>
              {b.testimonialId && !quotes.some((q) => q.id === b.testimonialId) ? <option value={b.testimonialId}>A testimonial that can no longer be quoted</option> : null}
              {quotes.map((q) => (
                <option key={q.id} value={q.id}>
                  {q.by || "No name"}: {q.words.length > 60 ? `${q.words.slice(0, 57)}...` : q.words}
                </option>
              ))}
            </Select>
          </Field>
          {b.testimonialId && !quotes.some((q) => q.id === b.testimonialId) ? (
            <Alert tone="warning">This customer's words can no longer be quoted (withdrawn, or their contact archived): the live page leaves the quote out, and the page cannot go live with it. Take it out, or choose other words.</Alert>
          ) : b.testimonialId ? (
            <p className="growth-muted">These are the customer's words as they agreed them, under the name they chose. A change to either stops the page going live; a withdrawal hides the quote on the live page at once.</p>
          ) : null}
          <Field label="Who said it" optional hint="Their name, and where they are from if it helps.">
            <Input value={b.attribution} maxLength={PAGE_LIMITS.attribution} onValueChange={(v) => set({ attribution: v }, `by:${b.id}`)} />
          </Field>
        </>
      )}
      {b.type === "testimonials" && <WallInspector b={b} quotes={quotes} set={set} />}
      {b.type === "columns" && (
        <div className="growth-stack">
          <Field label="Columns" hint="Side by side on a wide screen; one under another on a phone.">
            <Segmented label="Columns" size="sm" value={String(b.columns.length)} onValueChange={(v) => onChange(setColumnCount(doc, b.id, Number(v) as 2 | 3))} options={[{ value: "2", label: "Two" }, { value: "3", label: "Three" }]} />
          </Field>
          {b.columns.map((col, column) => (
            <Field key={column} label={["First column", "Second column", "Third column"][column]!} hint={`${col.blocks.length} of ${PAGE_LIMITS.columnBlocks} blocks.`}>
              <div className="growth-actions">
                {PAGE_COLUMN_KINDS.map((type) => (
                  <Button
                    key={type}
                    type="button"
                    size="sm"
                    disabled={col.blocks.length >= PAGE_LIMITS.columnBlocks}
                    onClick={() => {
                      const done = insertInPageColumn(doc, b.id, column, type);
                      onChange(done.doc);
                      onSelect(done.id);
                    }}
                  >
                    <Icon name="plus" />
                    {PAGE_BLOCK_LABEL[type]}
                  </Button>
                ))}
              </div>
            </Field>
          ))}
        </div>
      )}
      {b.type === "personalise" && (
        <div className="growth-stack">
          <RadioCards
            legend={PERSONALISE_WORDS.audience}
            value={b.for.who}
            onValueChange={(v) => set({ for: v === "topic" ? { who: "topic", topicId: b.for.who === "topic" ? b.for.topicId : (props.topics?.[0]?.id ?? "") } : { who: "known" } })}
            options={[
              { value: "known", label: PERSONALISE_WORDS.known.label, description: PERSONALISE_WORDS.known.hint },
              { value: "topic", label: PERSONALISE_WORDS.topic.label, description: PERSONALISE_WORDS.topic.hint },
            ]}
          />
          {b.for.who === "topic" ? (
            <Field label={PERSONALISE_WORDS.topicLabel}>
              <Picker
                aria-label={PERSONALISE_WORDS.topicLabel}
                value={b.for.topicId}
                placeholder={PERSONALISE_WORDS.noTopic}
                onValueChange={(topicId) => set({ for: { who: "topic", topicId } })}
                options={(props.topics ?? []).map((t) => ({ value: t.id, label: t.name }))}
              />
            </Field>
          ) : null}
          {(["yes", "no"] as const).map((slot, column) => (
            <Field key={slot} label={slot === "yes" ? PERSONALISE_WORDS.yesSlot(b.for.who) : PERSONALISE_WORDS.noSlot} hint={`${b[slot].length} of ${PAGE_LIMITS.personaliseSlotBlocks} blocks.`}>
              <div className="growth-actions">
                {PAGE_SLOT_KINDS.map((type) => (
                  <Button
                    key={type}
                    type="button"
                    size="sm"
                    disabled={b[slot].length >= PAGE_LIMITS.personaliseSlotBlocks}
                    onClick={() => {
                      const done = insertInPageColumn(doc, b.id, column, type);
                      onChange(done.doc);
                      onSelect(done.id);
                    }}
                  >
                    <Icon name="plus" />
                    {PAGE_BLOCK_LABEL[type]}
                  </Button>
                ))}
              </div>
            </Field>
          ))}
          <Insight variant="inline" provenance={PERSONALISE_WORDS.insightSource}>
            {PERSONALISE_WORDS.insight}
          </Insight>
        </div>
      )}
      {b.type === "menu" && (
        <div className="growth-stack">
          <p className="growth-muted">{MENU_BLOCK_WORDS.about}</p>
          {props.menuHref ? (
            <Link asChild>
              <NextLink href={props.menuHref}>{MENU_BLOCK_WORDS.open}</NextLink>
            </Link>
          ) : null}
        </div>
      )}
      {found.parent ? (
        <Button type="button" variant="ghost" size="sm" onClick={() => onSelect(found.parent!.id)}>
          <Icon name={found.parent.type === "personalise" ? "user-check" : "columns-3"} />
          {found.parent.type === "personalise" ? "Select the personalised block" : "Select the columns"}
        </Button>
      ) : null}
      {props.foot ?? null}
    </div>
  );
}

function FormSettings({ block: b, forms, set, onMakeForm, formHref, figures }: InspectorProps & { block: Extract<AnyPageBlock, { type: "form" }>; set: (patch: Partial<AnyPageBlock>, key?: string) => void }) {
  const form = forms.find((f) => f.id === b.formId);
  const make = async () => {
    if (!onMakeForm) return;
    const done = await answerOf(onMakeForm());
    if (done.form) set({ formId: done.form.id });
  };
  return (
    <>
      <Field label="The form" required hint="The form is built in Forms: its questions and words are changed there, from the form's page.">
        <Select value={b.formId} onChange={(event) => set({ formId: event.target.value })}>
          <option value="">Choose a form</option>
          {forms.map((f) => (
            <option key={f.id} value={f.id}>
              {f.title}
            </option>
          ))}
        </Select>
      </Field>
      {form ? (
        <div className="growth-stack-tight">
          {form.state === "open" ? null : <span className="growth-muted">{form.state === "archived" ? "This form is archived: the block says the sign-up has closed." : "This form takes no sign-ups now: the block says sign-ups are paused. Its page says why."}</span>}
          <Link asChild>
            <NextLink href={formHref(form.id)}>Open the form</NextLink>
          </Link>
        </div>
      ) : null}
      {onMakeForm ? (
        <PressButton type="button" size="sm" onPress={make}>
          <Icon name="plus" />
          Make a sign-up form
        </PressButton>
      ) : (
        <Alert tone="info">In the prototype nothing is saved, so no new form is made here.</Alert>
      )}
      {figures ? (
        <section className="growth-ins-sec" aria-labelledby={`so-far-${b.id}`}>
          <span id={`so-far-${b.id}`} className="growth-ins-label">
            Through this page, the last 30 days
          </span>
          <div className="growth-ins-figures">
            <div>
              <b>{figures.signups.toLocaleString("en-GB")}</b>
              <span>{figures.signups === 1 ? "sign-up" : "sign-ups"}</span>
            </div>
            {/* A figure that is not there yet is not drawn. */}
            {figures.per100 === null ? null : (
              <div>
                <b>{figures.per100.toLocaleString("en-GB", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}</b>
                <span>per 100 views</span>
              </div>
            )}
          </div>
        </section>
      ) : null}
    </>
  );
}

/** At most 12. Add the featured ones takes a copy of the featured list now, never a link to it. */
function WallInspector({ b, quotes, set }: { b: Extract<AnyPageBlock, { type: "testimonials" }>; quotes: readonly QuotableWords[]; set: (patch: Partial<Extract<AnyPageBlock, { type: "testimonials" }>>, key?: string) => void }) {
  const byId = new Map(quotes.map((q) => [q.id, q]));
  const chosen = b.testimonialIds;
  const max = PAGE_LIMITS.wallTestimonials;
  const short = (w: string) => (w.length > 90 ? `${w.slice(0, 87)}...` : w);
  const featured = quotes.filter((q) => q.featured).map((q) => q.id);
  return (
    <div className="growth-stack">
      <Field label="Heading" optional>
        <Input value={b.heading} maxLength={PAGE_LIMITS.wallHeading} onValueChange={(v) => set({ heading: v }, `wall.heading:${b.id}`)} />
      </Field>
      {quotes.length === 0 ? (
        <EmptyState
          headingLevel={3}
          title="No agreed testimonials yet"
          hint="A wall shows only words customers agreed to share."
          action={
            <Link asChild>
              <NextLink href="/reviews#testimonials">Reviews, Testimonials</NextLink>
            </Link>
          }
        />
      ) : (
        <>
          <CheckboxGroup
            legend="Which testimonials"
            hint={`${chosen.length} of ${max} chosen. Only words customers agreed to share. A testimonial they withdraw leaves the page at once.`}
            value={chosen as string[]}
            onValueChange={(next) => set({ testimonialIds: [...chosen.filter((id) => next.includes(id)), ...next.filter((id) => !chosen.includes(id))].slice(0, max) })}
            options={quotes.map((q) => ({ value: q.id, label: q.name || q.by || "No name", description: short(q.words), disabled: !chosen.includes(q.id) && chosen.length >= max }))}
          />
          {featured.length ? (
            <Button type="button" size="sm" onClick={() => set({ testimonialIds: [...new Set([...chosen, ...featured])].slice(0, max) })}>
              <Icon name="star" /> Add the featured ones
            </Button>
          ) : null}
        </>
      )}
      {chosen.length > 1 ? (
        <SortableList
          label="Their order on the page"
          items={chosen.map((id) => ({ id, label: byId.get(id)?.name || byId.get(id)?.by || "A testimonial that can no longer be shown" }))}
          onReorder={(items) => set({ testimonialIds: items.map((i) => i.id) })}
          renderItem={(item) => <span>{item.label}</span>}
        />
      ) : null}
      {chosen.some((id) => !byId.has(id)) ? <Alert tone="warning">A testimonial chosen here can no longer be shown (withdrawn, or its contact archived): the live page leaves it out, and the page cannot go live with it. Take it out.</Alert> : null}
      <Field label="Layout">
        <Segmented label="Layout" size="sm" value={b.layout} onValueChange={(v) => set({ layout: v as "grid" })} options={[{ value: "grid", label: "Grid" }, { value: "list", label: "List" }]} />
      </Field>
      <Switch label="Show the company line" checked={b.showDetail} onCheckedChange={(on) => set({ showDetail: on })} />
    </div>
  );
}
