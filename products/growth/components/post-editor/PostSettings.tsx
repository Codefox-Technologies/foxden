"use client";

import { useEffect, useState } from "react";
import { answerOf, refused } from "@/components/shell/answers";
import { Switch } from "@/packages/brand/react/Choice";
import { Button, Select } from "@/packages/brand/react/controls";
import { WallTime } from "@/components/social/WallTime";
import { Field } from "@/packages/brand/react/Form";
import { ImageGrid } from "@/packages/brand/react/ImageGrid";
import { Icon } from "@/packages/brand/react/icons";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { LinkPreview } from "@/packages/brand/react/LinkPreview";
import { SearchPreview } from "@/packages/brand/react/SearchPreview";
import { MultiSelect } from "@/packages/brand/react/TagInput";
import type { LibraryImage } from "@/components/email-editor/Palette";
import { POST_LIMITS, type PostDocument, type PostHead, type PostSettings } from "@/lib/blog/document";
import type { BlogCategoryView } from "@/lib/blog/render";

type OnHead = (patch: Partial<PostHead>, key?: string) => void;
type OnSettings = (patch: Partial<PostSettings>, key?: string) => void;

export function postSlugOf(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 80);
}

const Head = ({ id, children }: { id: string; children: string }) => (
  <h3 className="growth-page-settings-head" id={id}>
    {children}
  </h3>
);

export function AddressSection({ prefix, slug, onSlug, locked }: { prefix: string; slug: string; onSlug: (slug: string) => void; locked: string | null }) {
  return (
    <section className="growth-stack" aria-labelledby="post-address">
      <Head id="post-address">Address</Head>
      <Field label="Where people read it" hint={locked ?? "Lower-case letters, digits and hyphens. Once the post is live, its address stays as it is: people may have it already."}>
        <Input value={slug} disabled={Boolean(locked)} leading={<span className="growth-page-prefix">{prefix}</span>} maxLength={80} onValueChange={(v) => onSlug(postSlugOf(v))} />
      </Field>
    </section>
  );
}

export function CategoriesSection({
  doc,
  categories,
  onHead,
  onMake,
  heading = true,
}: {
  doc: PostDocument;
  categories: readonly BlogCategoryView[];
  onHead: OnHead;
  /** The category, or why not; absent where nothing is saved. */
  onMake?: (name: string) => Promise<{ category?: BlogCategoryView; error?: string }>;
  heading?: boolean;
}) {
  const [name, setName] = useState("");
  const [making, setMaking] = useState(false);
  const [error, setError] = useState<string>();
  const ids = doc.head.categoryIds;
  const options = categories.filter((c) => !c.archived || ids.includes(c.id)).map((c) => ({ value: c.id, label: c.archived ? `${c.name} (archived)` : c.name }));
  const make = async () => {
    if (!onMake || !name.trim()) return;
    setMaking(true);
    setError(undefined);
    const done = await answerOf(onMake(name.trim()));
    setMaking(false);
    if (done.error || !done.category) return setError(refused(done, "The category could not be made. Try again."));
    setName("");
    if (ids.length < POST_LIMITS.categories) onHead({ categoryIds: [...ids, done.category.id] });
  };
  return (
    <section className="growth-stack" aria-labelledby={heading ? "post-categories" : undefined} aria-label={heading ? undefined : "Categories"}>
      {heading ? <Head id="post-categories">Categories</Head> : null}
      <Field label={heading ? "Where it is listed" : "Categories"} optional hint={`Up to ${POST_LIMITS.categories}. The first is the post's section, shown above its headline.`}>
        <MultiSelect options={options} value={ids} max={POST_LIMITS.categories} emptyText="No category by that name. Make it below." onValueChange={(next) => onHead({ categoryIds: next })} />
      </Field>
      {onMake ? (
        <Field label="New category" optional error={error}>
          <div className="growth-post-inline">
            <Input value={name} maxLength={60} onValueChange={setName} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void make(); } }} />
            <Button type="button" size="sm" loading={making} loadingLabel="Making it…" disabled={!name.trim()} onClick={() => void make()}>
              <Icon name="plus" />
              Make it
            </Button>
          </div>
        </Field>
      ) : null}
    </section>
  );
}

export function BylineSection({ doc, images, me, company, onHead, heading = true, nameId }: { doc: PostDocument; images: readonly LibraryImage[]; me: string; company: string; onHead: OnHead; heading?: boolean; nameId?: string }) {
  const b = doc.head.byline;
  const set = (patch: Partial<PostHead["byline"]>, key?: string) => onHead({ byline: { ...b, ...patch } }, key);
  return (
    <section className="growth-stack" aria-labelledby={heading ? "post-byline" : undefined} aria-label={heading ? undefined : "Byline"}>
      {heading ? <Head id="post-byline">Byline</Head> : null}
      <Field label="Who wrote it" optional hint="Words, shown under the headline. A person's photo is never taken from their profile.">
        <Input id={nameId} value={b.name} maxLength={POST_LIMITS.bylineName} onValueChange={(v) => set({ name: v }, "byline.name")} />
      </Field>
      <div className="growth-actions">
        {me ? (
          <Button type="button" size="xs" variant="ghost" onClick={() => set({ name: me.slice(0, POST_LIMITS.bylineName) })}>
            Use my name
          </Button>
        ) : null}
        {company ? (
          <Button type="button" size="xs" variant="ghost" onClick={() => set({ name: company.slice(0, POST_LIMITS.bylineName), picture: "" })}>
            Use the company&apos;s name
          </Button>
        ) : null}
      </div>
      <Field label="A line about them" optional>
        <Textarea value={b.about} maxLength={POST_LIMITS.bylineAbout} rows={2} autoGrow onValueChange={(v) => set({ about: v.replace(/\s*\n\s*/g, " ") }, "byline.about")} />
      </Field>
      <Field label="Their picture" optional hint="One of your images, shown small and round beside the name.">
        <Select value={b.picture} onChange={(event) => set({ picture: event.target.value })}>
          <option value="">None</option>
          {images.map((i) => (
            <option key={i.id} value={i.src}>
              {i.name || "A picture"} ({i.width} x {i.height})
            </option>
          ))}
        </Select>
      </Field>
    </section>
  );
}

export function SharingSection({ doc, blogName, address, host, images, onSettings }: { doc: PostDocument; blogName: string; address: string; host: string; images: readonly LibraryImage[]; onSettings: OnSettings }) {
  const s = doc.settings;
  const title = s.title || doc.head.headline || "Untitled post";
  const description = s.description || doc.head.standfirst;
  const card = s.image || doc.head.cover.src;
  return (
    <section className="growth-stack" aria-labelledby="post-sharing">
      <Head id="post-sharing">Search and sharing</Head>
      <div className="growth-stack-tight">
        <span className="growth-ins-label">In search results</span>
        <SearchPreview siteName={blogName} url={address} title={title} description={description} />
      </div>
      <div className="growth-stack-tight">
        <span className="growth-ins-label">Where it is shared</span>
        <LinkPreview title={title} description={description} image={card || null} host={host} />
      </div>
      <Field label="Title" optional hint={`The browser tab and the search result. Without one, the headline. About ${POST_LIMITS.titleShown} characters show.`}>
        <Input value={s.title} maxLength={POST_LIMITS.title} onValueChange={(v) => onSettings({ title: v }, "settings.title")} />
      </Field>
      <Field label="Description" optional hint="One or two sentences under the title in search results, and on the card where the link is shared. Without one, the standfirst.">
        <Textarea value={s.description} maxLength={POST_LIMITS.description} rows={2} autoGrow showCount onValueChange={(v) => onSettings({ description: v.replace(/\s*\n\s*/g, " ") }, "settings.description")} />
      </Field>
      <Field label="Link card picture" optional hint={`Shown where the link is shared. Without one, the cover. ${POST_LIMITS.cardWidth.toLocaleString("en-GB")} pixels wide suits most places.`}>
        {images.length ? (
          <div className="growth-stack-tight">
            <ImageGrid label="Pictures for the link card" images={images.map((i) => ({ id: i.src, src: i.src, label: i.name || "A picture", detail: `${i.width} x ${i.height}` }))} selected={s.image || null} onPick={(picked) => onSettings({ image: picked.id })} />
            {s.image ? (
              <Button type="button" size="xs" variant="ghost" onClick={() => onSettings({ image: "" })}>
                Use the cover
              </Button>
            ) : null}
          </div>
        ) : (
          <p className="growth-muted">Upload a picture from the editor&apos;s Images first.</p>
        )}
      </Field>
      <Switch label="Let search engines list this post" checked={s.index} onCheckedChange={(on) => onSettings({ index: on })} />
    </section>
  );
}

/** On the person's own clock. */
export function ScheduleSection({ value, onValue }: { value: string; onValue: (wall: string) => void }) {
  const [zone, setZone] = useState<string | null>(null);
  useEffect(() => setZone(Intl.DateTimeFormat().resolvedOptions().timeZone), []);
  return (
    <section className="growth-stack" aria-labelledby="post-schedule">
      <Head id="post-schedule">Schedule</Head>
      <WallTime label="Publish at this time instead of now" timeLabel="Time" clearable hint="Leave it empty to publish when you press Publish." value={value} onValueChange={onValue} timeZone={zone ?? undefined} />
      {value && zone ? <p className="growth-muted">On your own clock: {zone}. The post is checked again at that time.</p> : null}
    </section>
  );
}
