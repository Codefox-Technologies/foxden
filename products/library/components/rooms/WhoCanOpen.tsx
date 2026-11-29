"use client";

import { useEffect, useState, useTransition } from "react";
import { RadioCards } from "@/packages/brand/react/Choice";
import { copyText } from "@/packages/brand/react/copy";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { toast, toastError } from "@/packages/brand/react/toast-store";
import { caught } from "./failed";
import type { RoomAccessMode } from "@/lib/rooms/rooms";
import { Segmented } from "@/packages/brand/react/Filter";
import { NumberInput } from "@/packages/brand/react/inputs";
import { OPEN_JOINS_CHOICES, OPEN_JOINS_DEFAULT, OPEN_JOINS_MAX, OPEN_JOINS_MIN, OPEN_JOINS_WORDS, openJoinsSaid, parseOpenJoins } from "@/lib/rooms/open-link-limit";
import { newRoomLinkAction, roomLinkAgainAction, setAccessAction, setOpenJoinsAction } from "@/app/(app)/rooms/[id]/publish-actions";
import styles from "./rooms.module.css";

export interface AccessFacts {
  roomId: string;
  access: RoomAccessMode;
  /** Email is set up here: the domain's way in checks an address with a code. */
  mail: boolean;
  /** The company email domains the room names. */
  allowed: string[];
  /** New people the open link lets in an hour (0099, lib/rooms/open-link-limit.ts). */
  openJoins: number;
}

/** What each way in is called, and what it means for the people opening the room and for what its owner then sees. */
/**
 * The other way to send a page outside, said where a room's open link is chosen (readiness L04, owner:
 * both stay, each says when to use the other). A page's Share dialog says the same the other way round.
 */
export const SHARE_LINK_INSTEAD = "A room shows you who read what. For a quick read-only copy with a password and nothing tracked, use Share on the page instead.";

export function accessOptions(f: Pick<AccessFacts, "mail" | "allowed">) {
  // Only the domains the room names. A suggestion drawn from its visitors' addresses is the domain field's start, never the label: a visitor of an open link must not rename the room's way in.
  const at = f.allowed.length ? f.allowed.join(", ") : null;
  return [
    { value: "named", label: "Only people I name", description: "Each person gets a link of their own." },
    { value: "open", label: "Anyone with the link", description: "One link to send or post. Whoever opens it says who they are." },
    {
      value: "domain",
      label: at ? `Anyone at ${at}` : "Anyone at one company",
      description: f.mail ? "One link for a company. Each person confirms their work email." : "Needs email, which is not set up here yet.",
      disabled: !f.mail,
    },
  ];
}

/** The choice alone, for the Publish dialog: nothing is saved until the room is published. */
export function AccessChoice({ facts, value, onValueChange, domain, onDomain, suggested, disabled, labelledBy, limitBelow = false }: { /** The heading that names the choice, where the screen already draws one. */ labelledBy?: string; /** The hourly number's own control is drawn under it, so it is not sent elsewhere for. */ limitBelow?: boolean; facts: AccessFacts; value: RoomAccessMode; onValueChange: (v: RoomAccessMode) => void; domain: string; onDomain: (d: string) => void; suggested: string | null; disabled?: boolean }) {
  return (
    <>
      <RadioCards {...(labelledBy ? { "aria-labelledby": labelledBy } : { label: "Who can open it" })} className={styles.accessCards} name="room-access" options={accessOptions(facts)} value={value} onValueChange={(v) => onValueChange(v as RoomAccessMode)} disabled={disabled} />
      {value === "domain" && !facts.allowed.length && (
        <Field label="The company's email domain" hint="The part after the @ in their addresses, such as northwind.example.">
          <Input value={domain} onValueChange={onDomain} placeholder="northwind.example" autoComplete="off" spellCheck={false} />
        </Field>
      )}
      {/* One quiet line, no second form: the number is the room's, changed in Share once the link exists. */}
      {value === "open" && (
        <p className="fx-hint" data-open-joins-note="">
          The link lets in up to {openJoinsSaid(facts.openJoins)}, and {OPEN_JOINS_MAX} people in all.{limitBelow ? "" : " You can change the hourly number in Share, under Change."} {SHARE_LINK_INSTEAD}
        </p>
      )}
    </>
  );
}

const OWN = "own";

/**
 * How many new people the open link lets in each hour, beside the choice it belongs to: three numbers by name or
 * the room's own, saved as it is picked. What it is for and what happens at the limit are said under it.
 */
export function OpenLinkLimit({ roomId, hourly, disabled }: { roomId: string; hourly: number; disabled?: boolean }) {
  const [busy, start] = useTransition();
  const named = (n: number) => (OPEN_JOINS_CHOICES as readonly number[]).includes(n);
  const [choice, setChoice] = useState(named(hourly) ? String(hourly) : OWN);
  const [own, setOwn] = useState(String(hourly));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setChoice(named(hourly) ? String(hourly) : OWN);
    setOwn(String(hourly));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- follows the room's saved number alone
  }, [hourly]);
  const save = (value: string) => {
    if (parseOpenJoins(value) === null) return setError(OPEN_JOINS_WORDS.bounds);
    setError(null);
    if (Number(value) === hourly) return;
    start(async () => {
      const done = await caught("The number did not change", setOpenJoinsAction(roomId, value));
      if (!done) return;
      if (done.error) return void toastError("The number did not change", new Error(done.error));
      toast(done.notice ?? "Saved.", { tone: "success" });
    });
  };
  const pick = (next: string) => {
    // A closed room's number waits, as its way in does; so does a second pick while one is being saved.
    if (disabled || busy) return;
    setChoice(next);
    setError(null);
    if (next !== OWN) save(next);
  };
  return (
    <div className={styles.openJoins} data-open-joins={hourly}>
      <span className="fx-label" aria-hidden="true">
        {OPEN_JOINS_WORDS.label}
      </span>
      <Segmented
        label={OPEN_JOINS_WORDS.label}
        size="sm"
        value={choice}
        onValueChange={pick}
        options={[...OPEN_JOINS_CHOICES.map((n) => ({ value: String(n), label: String(n) })), { value: OWN, label: "Other" }]}
      />
      {choice === OWN && (
        <form
          className={styles.openJoinsOwn}
          onSubmit={(event) => {
            event.preventDefault();
            save(own);
          }}
        >
          <Field label="Your own number" error={error}>
            <NumberInput min={OPEN_JOINS_MIN} max={OPEN_JOINS_MAX} value={own} onValueChange={setOwn} unit="an hour" disabled={disabled || busy} />
          </Field>
          <button type="submit" className="fx-btn fx-btn-sm" disabled={disabled || busy || Number(own) === hourly}>
            Save
          </button>
        </form>
      )}
      <p className="fx-hint">{OPEN_JOINS_WORDS.hint}</p>
    </div>
  );
}

/** Copies the room's link, saying what whoever opens it meets. */
export async function copyRoomLink(link: string, access: RoomAccessMode): Promise<void> {
  const what = access === "open" ? "Whoever opens it says who they are and goes straight in." : "Whoever opens it confirms their work address to get in.";
  if (await copyText(link)) toast(`The room's link is copied. ${what}`, { tone: "success" });
  else toast(`Your browser did not let it be copied. The room's link: ${link}`);
}

/**
 * Who can open a published room, changed in place (the side panel's Share): the three ways in, and the room's link
 * to copy while one of them goes by it. A change that stops the room's link asks first. Unpublish is the bar's.
 */
export function WhoCanOpen({ facts, suggested, closed, labelledBy }: { facts: AccessFacts; suggested: string | null; closed: boolean; labelledBy: string }) {
  const [busy, start] = useTransition();
  const confirm = useConfirm();
  const [value, setValue] = useState(facts.access);
  const [changing, setChanging] = useState(false);
  const [domain, setDomain] = useState(suggested ?? "");
  useEffect(() => setValue(facts.access), [facts.access]);
  useEffect(() => setDomain((was) => was || suggested || ""), [suggested]);
  const needsDomain = value === "domain" && !facts.allowed.length;

  const save = (next: RoomAccessMode) =>
    start(async () => {
      const done = await caught("Who can open it did not change", setAccessAction(facts.roomId, next, domain));
      if (!done) return setValue(facts.access);
      if (!done.ok) {
        setValue(facts.access);
        return void toastError("Who can open it did not change", new Error(done.error));
      }
      toast(next === "named" ? "Only the people you name can open it now. The room's link has stopped." : "Saved. Copy the room's link to pass it on.", { tone: "success" });
      // Chosen: the cards fold back to the one line that says it, with its link.
      setChanging(false);
    });
  const change = async (next: RoomAccessMode) => {
    if (next === value) return;
    if (next === "named" && facts.access !== "named" && !(await confirm({ title: "Stop the room's link?", message: "It stops opening at once. Everyone who came in through it keeps a link of their own.", confirmLabel: "Stop the link" }))) return;
    setValue(next);
    // The domain's way in waits for its domain, saved with it by the button below.
    if (next === "domain" && !facts.allowed.length) return;
    save(next);
  };
  const copy = () =>
    start(async () => {
      const got = await caught("The link was not copied", roomLinkAgainAction(facts.roomId));
      if (!got) return;
      if (!got.ok && got.unreadable) {
        // The room's link works but cannot be shown again: a new one is made only when asked for, since the old one then stops.
        if (!(await confirm({ title: "Make a new link?", message: `${got.error} Everyone who came in through the old link keeps a link of their own.`, confirmLabel: "Make a new link", tone: "danger" }))) return;
        const made = await caught("No new link was made", newRoomLinkAction(facts.roomId));
        if (!made) return;
        if (!made.ok || !made.link) return void toastError("No new link was made", new Error(made.ok ? "This room has no link." : made.error));
        return void (await copyRoomLink(made.link, facts.access));
      }
      if (!got.ok || !got.link) return void toastError("The link was not copied", new Error(got.ok ? "This room has no link." : got.error));
      await copyRoomLink(got.link, facts.access);
    });
  const now = accessOptions(facts).find((o) => o.value === facts.access)!;
  // As it stands, in a line: the choice is made once and read many times, so the three cards wait behind Change.
  if (!changing)
    return (
      <div className={styles.accessNow} data-room-access={facts.access}>
        <span className={styles.accessNowIcon} aria-hidden="true">
          <Icon name={facts.access === "named" ? "users" : "globe"} />
        </span>
        <span className={styles.accessNowText}>
          <strong>{facts.access === "named" ? "Only people you name" : now.label}</strong>
          <span>{facts.access === "named" ? "Each person has a link of their own." : facts.access === "open" ? "One link. Whoever opens it says who they are." : "One link. Each person confirms their work email."}</span>
        </span>
        <span className={styles.accessNowActions}>
          {facts.access !== "named" && (
            <button type="button" className="fx-btn fx-btn-sm" disabled={busy} onClick={copy}>
              <Icon name="link" />
              <span>Copy link</span>
            </button>
          )}
          <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost" disabled={closed} onClick={() => setChanging(true)}>
            Change<span className="fx-sr-only"> who can open it</span>
          </button>
        </span>
        {/* The hourly number waits behind Change, unless this room has set its own: what is in use always shows. */}
        {facts.access === "open" && facts.openJoins !== OPEN_JOINS_DEFAULT && <OpenLinkLimit roomId={facts.roomId} hourly={facts.openJoins} disabled={closed} />}
      </div>
    );
  return (
    <>
      <AccessChoice labelledBy={labelledBy} facts={facts} value={value} onValueChange={(v) => void change(v)} domain={domain} onDomain={setDomain} suggested={suggested} disabled={busy || closed} limitBelow={facts.access === "open"} />
      {facts.access === "open" && value === "open" && <OpenLinkLimit roomId={facts.roomId} hourly={facts.openJoins} disabled={closed} />}
      <div className={styles.accessActions}>
        {needsDomain && (
          <button type="button" className="fx-btn fx-btn-primary" disabled={busy || !domain.trim()} onClick={() => save("domain")}>
            Save
          </button>
        )}
        <button
          type="button"
          className="fx-btn"
          disabled={busy}
          onClick={() => {
            setValue(facts.access);
            setChanging(false);
          }}
        >
          Done
        </button>
      </div>
    </>
  );
}
