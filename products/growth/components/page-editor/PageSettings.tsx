"use client";

import type { ReactNode } from "react";
import NextLink from "next/link";
import { OptionList } from "@/packages/brand/react/Builder";
import { Switch } from "@/packages/brand/react/Choice";
import { Button, Select } from "@/packages/brand/react/controls";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { ImageGrid } from "@/packages/brand/react/ImageGrid";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { Link } from "@/packages/brand/react/Link";
import { LinkPreview } from "@/packages/brand/react/LinkPreview";
import type { LibraryImage } from "@/components/email-editor/Palette";
import { ACCENTS, accentFill, BACKGROUNDS, type AccentId, type BackgroundId } from "@/lib/design/palette";
import { PAGE_LIMITS, type PageDocument, type PageSettings } from "@/lib/pages/document";

type OnSettings = (patch: Partial<PageSettings>, key?: string) => void;

export interface AddressProps {
  /** As a visitor types it: "growth.example.com/l/". */
  prefix: string;
  own: string;
  slug: string;
  onSlug: (slug: string) => void;
  /** Why the address cannot change now (the page is live), or null. */
  locked: string | null;
  /** None, and the page lives at Growth's own. */
  domains: ReadonlyArray<{ id: string; host: string }>;
  domainId: string | null;
  onDomain: (id: string | null) => void;
  /** The home page of its domain, opened at the address alone. */
  isHome: boolean;
  onHome: (home: boolean) => void;
}

export function slugOf(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 60);
}

export function AddressSection({ prefix, own, slug, onSlug, locked, domains, domainId, onDomain, isHome, onHome }: AddressProps) {
  const domain = domains.find((d) => d.id === domainId) ?? null;
  return (
    <section className="growth-stack" aria-labelledby="page-address">
      <h3 className="growth-page-settings-head" id="page-address">
        Address
      </h3>
      {domains.length ? (
        <Field label="Where it lives" hint={locked ?? "An address of your own is added in Settings, Websites."}>
          <Select value={domainId ?? ""} disabled={Boolean(locked)} onChange={(event) => onDomain(event.target.value || null)}>
            <option value="">{own}</option>
            {domains.map((d) => (
              <option key={d.id} value={d.id}>
                {d.host}/
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      {domain ? <Switch label={`The home page of ${domain.host}, opened at the address alone`} checked={isHome} disabled={Boolean(locked)} onCheckedChange={onHome} /> : null}
      {domain && isHome ? (
        <p className="growth-muted">{`People open it at https://${domain.host}/`}</p>
      ) : (
        <Field label="Where people open it" hint={locked ?? "Lower-case letters, digits and hyphens. Once the page is live, its address stays as it is: people may have it already."}>
          <Input value={slug} disabled={Boolean(locked)} leading={<span className="growth-page-prefix">{prefix}</span>} maxLength={60} onValueChange={(v) => onSlug(slugOf(v))} />
        </Field>
      )}
    </section>
  );
}

export function SharingSection({ doc, name, host, images, onSettings, suggest, makeCard }: { doc: PageDocument; name: string; host: string; images: readonly LibraryImage[]; onSettings: OnSettings; /** Only while the studio's helpers would answer. */ suggest?: ReactNode; /** A 1.91:1 picture, only while Foxden Admin's AI would make one. */ makeCard?: ReactNode }) {
  const s = doc.settings;
  return (
    <section className="growth-stack" aria-labelledby="page-sharing">
      <h3 className="growth-page-settings-head" id="page-sharing">
        Search and sharing
      </h3>
      <LinkPreview title={s.title || name || "Your page"} description={s.description} image={s.image || null} host={host} />
      <Field label="Title" optional hint={`The browser tab and the search result. Without one, the page's name. About ${PAGE_LIMITS.title} characters show.`}>
        <Input value={s.title} maxLength={PAGE_LIMITS.title} onValueChange={(v) => onSettings({ title: v }, "settings.title")} />
      </Field>
      <Field label="Description" optional hint="One or two sentences under the title in search results, and on the card where the link is shared.">
        <Textarea value={s.description} maxLength={PAGE_LIMITS.description} rows={2} autoGrow showCount onValueChange={(v) => onSettings({ description: v.replace(/\s*\n\s*/g, " ") }, "settings.description")} />
      </Field>
      {suggest ? <div>{suggest}</div> : null}
      <Field label="Link card picture" optional hint="Shown where the link is shared. 1200 by 630 pixels suits most places.">
        {images.length ? (
          <div className="growth-stack-tight">
            <ImageGrid label="Pictures for the link card" images={images.map((i) => ({ id: i.src, src: i.src, label: i.name || "A picture", detail: `${i.width} x ${i.height}` }))} selected={s.image || null} onPick={(picked) => onSettings({ image: picked.id })} />
            {s.image ? (
              <Button type="button" size="xs" variant="ghost" onClick={() => onSettings({ image: "" })}>
                No picture
              </Button>
            ) : null}
          </div>
        ) : (
          <p className="growth-muted">Upload a picture from the editor's Images first.</p>
        )}
      </Field>
      {makeCard ? <div>{makeCard}</div> : null}
      <Field label="Tab icon" optional hint="The small picture on the browser tab. A square picture works best.">
        <Select value={s.icon} onChange={(event) => onSettings({ icon: event.target.value })}>
          <option value="">None</option>
          {images.map((i) => (
            <option key={i.id} value={i.src}>
              {i.name || "A picture"} ({i.width} x {i.height})
            </option>
          ))}
        </Select>
      </Field>
      <Switch label="Let search engines list this page" checked={s.index} onCheckedChange={(on) => onSettings({ index: on })} />
      <Field label="Language" hint={'What the page is written in, as a short code: "en", "en-GB", "fr".'}>
        <Input value={s.language} maxLength={6} onValueChange={(v) => onSettings({ language: v.trim() }, "settings.language")} />
      </Field>
    </section>
  );
}

export function LookSection({ doc, companyAccent, hasLogo, onSettings, heading = false }: { doc: PageDocument; companyAccent: string | null; hasLogo: boolean; onSettings: OnSettings; heading?: boolean }) {
  const s = doc.settings;
  return (
    <section className="growth-stack" aria-label="Look">
      {heading ? <h3 className="growth-page-settings-head">Look</h3> : null}
      <Field label="Width">
        <Segmented label="Width" size="sm" value={s.width} onValueChange={(v) => onSettings({ width: v as PageSettings["width"] })} options={[{ value: "standard", label: "Standard" }, { value: "wide", label: "Wide" }]} />
      </Field>
      <Field label="Colour" hint={companyAccent ? "The hero's band, buttons and links wear it. Your company's colour is the one set in Foxden Admin." : "The hero's band, buttons and links wear it."}>
        <OptionList
          label="Colour"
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
      <Field label="Type" hint="Fonts every device already has: the page fetches none.">
        <Segmented label="Type" size="sm" value={s.type} onValueChange={(v) => onSettings({ type: v as PageSettings["type"] })} options={[{ value: "sans", label: "Clean" }, { value: "serif", label: "Classic" }]} />
      </Field>
      <Switch label={hasLogo ? "Show the company's logo at the top" : "Show the company's name at the top"} checked={s.header.show} onCheckedChange={(on) => onSettings({ header: { show: on } })} />
    </section>
  );
}

export function FooterSection({ doc, company, onSettings, heading = false }: { doc: PageDocument; company: { name: string; address: string | null }; onSettings: OnSettings; heading?: boolean }) {
  const f = doc.settings.footer;
  return (
    <section className="growth-stack" aria-label="Footer">
      {heading ? <h3 className="growth-page-settings-head">Footer</h3> : null}
      <p className="growth-muted">Every page ends with your company&apos;s name. Add what else a visitor should find there.</p>
      <Field label="Words" optional hint="A line or two: who you are, or how to reach you.">
        <Textarea value={f.words} maxLength={PAGE_LIMITS.footerWords} rows={2} autoGrow onValueChange={(v) => onSettings({ footer: { ...f, words: v } }, "footer.words")} />
      </Field>
      <Field label="Link to your privacy notice" optional hint="A page that takes sign-ups should link to one. An https address.">
        <Input value={f.privacyUrl} inputMode="url" placeholder="https://" onValueChange={(v) => onSettings({ footer: { ...f, privacyUrl: v.trim() } }, "footer.privacy")} />
      </Field>
      <Switch label="Show the postal address" checked={f.address} disabled={!company.address} onCheckedChange={(on) => onSettings({ footer: { ...f, address: on } })} />
      <div className="growth-stack-tight">
        {company.address ? company.address.split("\n").map((line) => <span key={line} className="growth-muted">{line}</span>) : <span className="growth-muted">No postal address yet.</span>}
        <Link asChild>
          <NextLink href="/settings/sending#postal-address">{company.address ? "Change it in Settings, Sending" : "Add it in Settings, Sending"}</NextLink>
        </Link>
      </div>
    </section>
  );
}
