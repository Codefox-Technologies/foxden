"use client";

import { useTransition } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { Field, Input, Select } from "@/packages/brand/react/controls";
import { ImageUpload } from "@/packages/brand/react/FileDrop";
import { toast, toastError } from "@/packages/brand/react/toast-store";
import { formatDate } from "@codefox/shared/format";
import { readFennecDealAction, setLogoAction, setLookAction } from "@/app/(app)/rooms/actions";
import { caught, toastRefusal } from "./failed";
import styles from "./rooms.module.css";

const UNSET: Record<string, string> = {
  org: "Your organisation has no colour or logo set yet, so the room is plain: black on white, under your organisation's name. Set them once in Settings, under Brand, and every room that follows them changes with them.",
  fennec: "The deal's company has no colour or logo in Fennec's brand kit (or this room is not linked to a deal), so the room is plain: black on white.",
  manual: "Nothing is set on this room yet, so it is plain: black on white.",
};

/** Where the room's look comes from, its accent's roles as visitors will see them, and a logo set on the room. */
export function LookForm({
  roomId,
  manage,
  source,
  sources,
  accent,
  unset,
  roles,
  logo,
  hasOwnLogo,
  logoKb,
  fennec = null,
}: {
  roomId: string;
  manage: boolean;
  source: string;
  sources: Array<{ value: string; label: string }>;
  accent: string;
  unset: boolean;
  roles: { accent: string; ink: string; fill: string; from: string | null };
  logo: string | null;
  hasOwnLogo: boolean;
  logoKb: number;
  /** The room's Fennec deal as Library last read it, for a room linked to one. */
  fennec?: { company: string | null; deal: string | null; readAt: string | null } | null;
}) {
  return (
    <div className={styles.stack}>
      <ActionForm<ActionState> action={setLookAction.bind(null, roomId)} className={styles.form} onError={toastRefusal("The look was not saved")}>
        <fieldset disabled={!manage} className={`${styles.stack} ${styles.fieldset}`}>
          <Field label="Where the look comes from">
            <Select name="source" defaultValue={source}>
              {sources.map((s) => (
                <option key={s.value} value={s.value}>{s.label}</option>
              ))}
            </Select>
          </Field>
          <Field label="Accent set on this room" hint="Used when the look is set on this room. A colour written #rrggbb; it is darkened along its own hue until it reads on the page.">
            <Input name="accent" maxLength={7} placeholder="#1f4fd8" defaultValue={accent} autoComplete="off" />
          </Field>
          {unset && <p className={styles.notice}>{UNSET[source] ?? UNSET.manual}</p>}
          {manage && (
            <div>
              <button type="submit" className="fx-btn fx-btn-primary">Save</button>
            </div>
          )}
        </fieldset>
      </ActionForm>
      {fennec && (
        <section className={styles.section} aria-labelledby="look-fennec">
          <h2 id="look-fennec" className={styles.sectionTitle}>From the Fennec deal</h2>
          <p className={styles.meta}>
            {fennec.readAt
              ? `${fennec.company ? `${fennec.company}'s brand kit` : "The deal has no company, so no brand kit"}${fennec.deal ? `, for ${fennec.deal}` : ""}, read from Fennec on ${formatDate(new Date(fennec.readAt))}.`
              : "Not read from Fennec yet."}{" "}
            Choose "The deal's company, from Fennec" above to wear it; a look set on this room outranks it.
          </p>
          {manage && (
            <ActionForm<ActionState> action={readFennecDealAction.bind(null, roomId)} className={styles.form} onError={toastRefusal("It was not read from Fennec")}>
              <div>
                <button type="submit" className="fx-btn fx-btn-sm">Read it again from Fennec</button>
              </div>
            </ActionForm>
          )}
        </section>
      )}
      <section className={styles.section} aria-labelledby="look-roles">
        <h2 id="look-roles" className={styles.sectionTitle}>As visitors see it</h2>
        <p className={styles.meta}>{roles.from ? `From ${roles.from}, cut for contrast on the room's white page.` : "A plain black on a white page, until the room has a colour of its own. A room never wears another company's colour."}</p>
        {/* Each role drawn as a visitor meets it on the white page: a rule, a line of text, a button. */}
        <div className={styles.swatches}>
          <span className={styles.swatch}>
            <span className={`${styles.swatchColour} ${styles.swatchMark}`}>
              <span style={{ background: roles.accent }} />
            </span>
            Marks and rules
          </span>
          <span className={styles.swatch}>
            <span className={`${styles.swatchColour} ${styles.swatchText}`} style={{ color: roles.ink }}>
              Text in the accent
            </span>
            Text
          </span>
          <span className={styles.swatch}>
            <span className={`${styles.swatchColour} ${styles.swatchButton}`}>
              <span style={{ background: roles.fill }}>Open</span>
            </span>
            Buttons
          </span>
        </div>
      </section>
      <section className={styles.section} aria-labelledby="look-logo">
        <h2 id="look-logo" className={styles.sectionTitle}>Logo</h2>
        {!(manage && hasOwnLogo) && (logo ? <img className={styles.logoPreview} src={logo} alt="The room's logo" /> : <p className={styles.meta}>No logo: the room's pages name the organisation.</p>)}
        {manage && <RoomLogo roomId={roomId} logo={hasOwnLogo ? logo : null} logoKb={logoKb} />}
      </section>
    </div>
  );
}

/**
 * A logo set on this room, in the library's image picker (readiness L75: a bare file input and an Upload button that
 * did nothing until pressed). A picked image is saved at once; removing it takes the room's own logo away.
 */
function RoomLogo({ roomId, logo, logoKb }: { roomId: string; logo: string | null; logoKb: number }) {
  const [busy, start] = useTransition();
  const save = (file: File | null) => {
    const form = new FormData();
    if (file) form.set("logo", file);
    else form.set("remove", "1");
    start(async () => {
      const done = await caught("The logo was not saved", setLogoAction(roomId, {}, form));
      if (!done) return;
      if (done.error) toastError("The logo was not saved", new Error(done.error));
      else toast(done.notice ?? "Saved.", { tone: "success" });
    });
  };
  return (
    <Field label="A logo set on this room" hint={`A PNG, JPEG or WebP, up to ${logoKb} KB. Used when the look is set on this room.`}>
      <ImageUpload
        value={logo}
        accept="image/png,image/jpeg,image/webp"
        maxSize={logoKb * 1024}
        label={logo ? "Drop a new logo here to replace it" : "Drop the room's logo here"}
        uploading={busy}
        onValueChange={save}
        onReject={(files) => toast(files[0]?.reason ?? "That image cannot be used.", { tone: "danger" })}
      />
    </Field>
  );
}
