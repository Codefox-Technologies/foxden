"use client";

import { useMemo, useState, useTransition, type ClipboardEvent } from "react";
import { Person } from "@/packages/brand/react/Avatar";
import { failWork, finishWork, startWork } from "@/packages/brand/react/BackgroundWork";
import { copyText, CopyField } from "@/packages/brand/react/copy";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Textarea } from "@/packages/brand/react/inputs";
import { TagInput } from "@/packages/brand/react/TagInput";
import { toast, toastError } from "@/packages/brand/react/toast-store";
import { addable, nameFromAddress, PLAN_WORDS, planInvites, type PlannedInvite } from "@/lib/rooms/invite-plan";
import { PlusIcon } from "@/components/icons";
import type { InviteeListItem } from "@/lib/rooms/invitees";
import { fillText, readerFields } from "@/lib/rooms/reader";
import { sendInvitationsAction, shareAction } from "@/app/(app)/rooms/[id]/people-actions";
import type { RoomAccessMode } from "@/lib/rooms/rooms";
import { caught } from "../failed";
import styles from "../rooms.module.css";

/**
 * Adding people to a room: one small dialog, opened from the room's side panel (and from Publish, for a room only
 * named people may open). People are typed or pasted in any form and become chips, each read as the room's rules
 * read it before anything is made; then Send invitations (after naming every one of them and what they will open,
 * G6) or Add and copy links, which sends nothing. The message they get is the room's welcome message, written on
 * the room's page itself. It also sends the invitations of people already added (`existing`).
 */

/** One of the room's Fennec deal's people, offered as someone to add. */
export interface SuggestedInvitee {
  contactId: string;
  name: string;
  email: string;
  company: string | null;
  role: string | null;
}

export interface ShareData {
  roomId: string;
  roomName: string;
  organisation: string;
  /** Who invitations come from: the room's owner. */
  owner: string;
  /** Where a reply to an invitation goes: the room's contact, else its owner. */
  replyTo: string;
  preparedFor: string | null;
  mail: boolean;
  closed: boolean;
  people: InviteeListItem[];
  /** "5 items; 2 open after you accept the NDA": what each person will open, in their own words (their invitation). */
  contents: string;
  /** The same said to whoever is sharing it: "2 open after they accept the NDA" (readiness L28). */
  ownerContents: string;
  welcomeNote: string | null;
  allowed: string[];
  /** New people the open link lets in an hour (0099). */
  openJoins: number;
  blocked: string[];
  suggested: SuggestedInvitee[];
  dealNote: string | null;
  /** Self-invitation: on, a link made, and kept so it can be copied (0044). */
  roomLink: { on: boolean; made: boolean; copyable: boolean };
  /** Who can open the room (0090). */
  access: RoomAccessMode;
  /** Whether its links answer (lib/rooms/rooms.ts `roomIsOut`): false for a draft, which takes no people until it is published. */
  out: boolean;
}

const first = (name: string) => name.split(/\s+/)[0] || name;

/** A chip's text: the name when one was given, else the address. */
const chipFor = (r: PlannedInvite) => (r.name === nameFromAddress(r.email) ? r.email : `${r.name} <${r.email}>`);

/** What one person's invitation says, as their mail or the copied message has it: the room's message with their name in it. */
function noteFor(data: ShareData, message: string, r: { name: string; email: string }) {
  return message.trim() ? fillText(message.trim(), readerFields({ name: r.name, email: r.email, company: null }, data.preparedFor)) : `${data.owner} at ${data.organisation} made a room for you: "${data.roomName}".`;
}

/** The invitation, as the first person added will get it. */
function Invitation({ data, message, rows }: { data: ShareData; message: string; rows: PlannedInvite[] }) {
  const r = rows[0]!;
  return (
    <figure className={styles.invitation}>
      <figcaption className={styles.invitationHead}>
        What {first(r.name)} gets{rows.length > 1 ? ", and each of the others with their own name" : ""}
      </figcaption>
      <div className={styles.invitationCard}>
        <p className={styles.invitationSubject}>
          {data.owner} sent you &quot;{data.roomName}&quot;
        </p>
        <p className={styles.invitationNote}>{noteFor(data, message, r)}</p>
        <p className={styles.meta}>{data.contents}.</p>
        <span className={styles.invitationButton} aria-hidden="true">
          Open the room
        </span>
      </div>
    </figure>
  );
}

/** Everyone a send goes to, by name and address, with what they will open (G6). */
function Recipients({ people, contents }: { people: Array<{ name: string; email: string }>; contents: string }) {
  return (
    <ul className={styles.recipients} aria-label="Who it goes to">
      {people.map((p) => (
        <li key={p.email}>
          <Person name={p.name} detail={`${p.email} · ${contents}`} size="xs" />
        </li>
      ))}
    </ul>
  );
}

/** Addresses' domains no company shares: a suggestion from them would name a mail provider, not a client. */
const MAIL_PROVIDERS = new Set(["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "yahoo.com", "icloud.com", "me.com", "proton.me", "protonmail.com", "aol.com"]);

/** The company domain most of these addresses share, to suggest for the room link; null when none does. */
export function suggestDomain(addresses: readonly string[], blocked: readonly string[]): string | null {
  const counts = new Map<string, number>();
  for (const a of addresses) {
    const d = a.split("@")[1]?.trim().toLowerCase();
    if (!d || MAIL_PROVIDERS.has(d) || blocked.some((b) => d === b || d.endsWith(`.${b}`))) continue;
    counts.set(d, (counts.get(d) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

type Pending = { kind: "new"; rows: PlannedInvite[] } | { kind: "existing"; people: InviteeListItem[] };

export function AddPeople({ data, open, onOpenChange, existing = null }: { data: ShareData; open: boolean; onOpenChange: (open: boolean) => void; /** People already in the room whose invitation is to be sent: the dialog opens on naming them. */ existing?: InviteeListItem[] | null }) {
  const [tokens, setTokens] = useState<string[]>([]);
  // What is typed and not yet a chip, kept as part of the draft when the dialog closes.
  const [typed, setTyped] = useState("");
  const message = data.welcomeNote ?? "";
  const [unread, setUnread] = useState<string[]>([]);
  const [chosen, setPending] = useState<Pending | null>(null);
  const pending: Pending | null = chosen ?? (existing?.length ? { kind: "existing", people: existing } : null);
  const [copied, setCopied] = useState<{ messages: Array<{ name: string; text: string }> } | null>(null);
  const [busy, start] = useTransition();
  const live = useMemo(() => data.people.filter((p) => !p.revokedAt), [data.people]);
  const rules = useMemo(() => ({ allowedDomains: data.allowed, blockedDomains: data.blocked }), [data.allowed, data.blocked]);
  const plan = useMemo(() => planInvites(tokens.join("\n"), rules, live.map((p) => p.email)), [tokens, rules, live]);
  const adding = addable(plan);
    const offered = useMemo(
    () =>
      data.suggested
        .filter((s) => !live.some((p) => p.email.toLowerCase() === s.email.toLowerCase()))
        .map((s) => ({ value: `${s.name} <${s.email}>`, label: s.name, detail: `${s.email} · from the Fennec deal` })),
    [data.suggested, live],
  );
  // The deal's people not yet in the room nor among the chips, offered as buttons too, as the paste box offered them.
  const waiting = data.suggested.filter((s) => !live.some((p) => p.email.toLowerCase() === s.email.toLowerCase()) && !plan.rows.some((r) => r.email === s.email.toLowerCase()));
  // Each chip's words: the name when one was given, else the address.
  const options = useMemo(() => {
    const own = tokens.filter((t) => !offered.some((o) => o.value === t)).map((t) => {
      const r = planInvites(t, rules, []).rows[0];
      return { value: t, label: r ? (r.name === nameFromAddress(r.email) ? r.email : r.name) : t };
    });
    return [...offered, ...own];
  }, [tokens, offered, rules]);
  const contacts = () => Object.fromEntries(data.suggested.filter((s) => tokens.includes(`${s.name} <${s.email}>`)).map((s) => [s.email.toLowerCase(), s.contactId]));

  // Closing keeps the draft: the chips stay, and an address typed but not yet added becomes one.
  const close = (keep = true) => {
    if (keep && typed.includes("@")) {
      const got = planInvites(typed, rules, []);
      if (got.rows.length) setTokens((was) => [...new Set([...was, ...got.rows.map(chipFor)])]);
    }
    setTyped("");
    onOpenChange(false);
    setPending(null);
    setCopied(null);
  };
  // Cancel drops the draft: the people not yet added.
  const cancel = () => {
    setTokens([]);
    setUnread([]);
    close(false);
  };
  const paste = (event: ClipboardEvent<HTMLDivElement>) => {
    const text = event.clipboardData.getData("text");
    if (!text.includes("@")) return;
    const got = planInvites(text, rules, []);
    if (!got.rows.length) return;
    event.preventDefault();
    setTokens((was) => [...new Set([...was, ...got.rows.map(chipFor)])]);
    setUnread(got.unread);
  };
  const changeTokens = (next: string[]) => {
    setTokens(next);
    setTyped("");
    if (!next.length) setUnread([]);
  };

  const sendNew = (rows: PlannedInvite[]) =>
    start(async () => {
      const work = startWork(`room-invite:${data.roomId}:${Date.now()}`, `Invitations to ${data.roomName}`, { href: `/rooms/${data.roomId}?panel=share` });
      const done = await caught("Nothing was sent", shareAction(data.roomId, rows.map((r) => `${r.name} <${r.email}>`).join("\n"), contacts(), "send"));
      if (!done) return void failWork(work, "Nothing was sent.");
      if (!done.ok) {
        failWork(work, done.error);
        return void toastError("Nothing was sent", new Error(done.error));
      }
      finishWork(work, { detail: done.notice });
      setTokens([]);
      setUnread([]);
      setPending(null);
      onOpenChange(false);
      toast(done.notice, { tone: "success" });
    });
  const sendExisting = (people: InviteeListItem[]) =>
    start(async () => {
      const done = await caught("Nothing was sent", sendInvitationsAction(data.roomId, people.map((p) => p.id)));
      if (!done) return;
      if (done.error) return void toastError("Nothing was sent", new Error(done.error));
      setPending(null);
      onOpenChange(false);
      toast(done.notice ?? "On their way.", { tone: "success" });
    });
  const addAndCopy = () =>
    start(async () => {
      const rows = adding;
      const done = await caught("Nobody was added", shareAction(data.roomId, rows.map((r) => `${r.name} <${r.email}>`).join("\n"), contacts(), "copy"));
      if (!done) return;
      if (!done.ok) return void toastError("Nobody was added", new Error(done.error));
      const messages = done.added.map((a) => {
        const link = done.links.find((l) => l.id === a.id)?.link;
        return { name: a.name, text: `${a.name} <${a.email}>\n${noteFor(data, message, a)}\n${link ?? "(no link: make them a new one from their row)"}\n${data.contents}. This link is yours; please keep it to yourself.` };
      });
      setTokens([]);
      setUnread([]);
      setCopied({ messages });
      // Several people's links are never put on the clipboard together: pasted into one mail, whoever got it could open
      // the room as any of them (readiness L34). Each message is copied on its own, below.
      if (messages.length > 1) toast(`${done.notice} Copy each person's message below and send it to them alone.`, { tone: "success" });
      else if (messages[0] && (await copyText(messages[0].text))) toast(`${done.notice} Their link is copied, in a message ready to paste.`, { tone: "success" });
      else toast(`${done.notice} Copy the message below.`);
    });

  const label = pending ? (pending.kind === "new" ? pending.rows : pending.people) : [];
  // Each view's title is its name.
  const heading = pending
    ? label.length === 1
      ? `Send ${label[0]!.name} their invitation?`
      : `Send ${label.length} invitations?`
    : copied
      ? copied.messages.length === 1
        ? "Their link is copied"
        : "Send each person their own link"
      : "Add people";
  return (
    <Dialog open={open || !!existing?.length} onOpenChange={(o) => (o ? onOpenChange(true) : close(true))}>
      <DialogContent size="md" closeLabel="Close" aria-label={heading}>
        {pending ? (
          <>
            <DialogTitle>{heading}</DialogTitle>
            <DialogDescription>
              {label.length === 1 ? "It goes" : "Each goes"} outside {data.organisation}, from this Vulpes, with a link of {label.length === 1 ? "their" : "each person's"} own to {data.roomName}. Replies go to {data.replyTo}.
            </DialogDescription>
            <div className={styles.dialogBody}>
              <Recipients people={label} contents={data.ownerContents} />
            </div>
            <div className={`${styles.formActions} ${styles.dialogBody}`}>
              <button type="button" className="fx-btn fx-btn-primary" disabled={busy} onClick={() => (pending.kind === "new" ? sendNew(pending.rows) : sendExisting(pending.people))}>
                <Icon name="send" />
                <span>{label.length === 1 ? "Send it" : `Send ${label.length} invitations`}</span>
              </button>
              <button type="button" className="fx-btn fx-btn-ghost" disabled={busy} onClick={() => (chosen ? setPending(null) : onOpenChange(false))}>
                {chosen ? "Back" : "Cancel"}
              </button>
            </div>
          </>
        ) : copied ? (
          <>
            <DialogTitle>{heading}</DialogTitle>
            <DialogDescription>
              {copied.messages.length === 1 ? "Nothing was sent. Send it to them alone: whoever has the link opens the room as that person." : "Nothing was sent. Copy each message and send it to that person alone: whoever has a link opens the room as that person."}
            </DialogDescription>
            <div className={styles.dialogBody}>
              {copied.messages.length === 1 ? (
                <Field label="The message">
                  <Textarea value={copied.messages[0]!.text} readOnly rows={8} />
                </Field>
              ) : (
                copied.messages.map((m) => (
                  <Field key={m.text} label={`For ${m.name}`}>
                    <CopyField value={m.text} label={`The message for ${m.name}`} action={`Copy ${m.name}'s message`}>
                      <Textarea value={m.text} readOnly rows={4} />
                    </CopyField>
                  </Field>
                ))
              )}
            </div>
            <div className={`${styles.formActions} ${styles.dialogBody}`}>
              {copied.messages.length === 1 && (
                <button type="button" className="fx-btn" onClick={() => void copyText(copied.messages[0]!.text).then((ok) => (ok ? toast("Copied again.", { tone: "success" }) : toastError("It was not copied", new Error("Your browser did not let it be copied. Select the message above and copy it."))))}>
                  <Icon name="copy" />
                  <span>Copy again</span>
                </button>
              )}
              <button type="button" className="fx-btn fx-btn-primary" onClick={() => close(false)}>
                Done
              </button>
            </div>
          </>
        ) : (
          <>
            <DialogTitle>{heading}</DialogTitle>
            <DialogDescription>Each person gets a link of their own, so you see who read what.</DialogDescription>
            {data.closed ? (
              <p className={`${styles.notice} ${styles.dialogBody}`}>
                This room is closed, so nobody new can be added. Publish it again first.
              </p>
            ) : (
              <section className={`${styles.shareSection} ${styles.dialogBody}`} aria-label="Add people">
                <Field label="Their email addresses" hint="Press Enter after each, or paste a whole list.">
                  <div onPasteCapture={paste}>
                    <TagInput value={tokens} onValueChange={changeTokens} onChange={(event) => setTyped(event.currentTarget.value)} options={options} placeholder={tokens.length ? "" : "name@company.com"} emptyText="Type a whole address, then press Enter." />
                  </div>
                </Field>
                {data.dealNote && <p className={styles.meta}>{data.dealNote}</p>}
                {waiting.length > 0 && (
                  <div className={styles.suggested} role="group" aria-label="From the Fennec deal">
                    <span className="fx-hint">From the Fennec deal:</span>
                    {waiting.map((x) => (
                      <button key={x.contactId} type="button" className="fx-btn fx-btn-sm" onClick={() => setTokens((was) => [...new Set([...was, `${x.name} <${x.email}>`])])} aria-label={`Add ${x.name} from the Fennec deal`}>
                        <PlusIcon />
                        <span>{x.name}</span>
                      </button>
                    ))}
                  </div>
                )}
                {/* Anyone typed who will not be added, and why: already in, blocked, listed twice. */}
                {plan.rows.some((r) => r.status !== "new" && r.status !== "outside") && (
                  <ul className={styles.recipients} aria-label="Not being added">
                    {plan.rows
                      .filter((r) => r.status !== "new" && r.status !== "outside")
                      .map((r, n) => (
                        <li key={`${r.email}-${n}`}>
                          <Person name={r.name} detail={`${r.email} · ${PLAN_WORDS[r.status]}`} size="xs" />
                        </li>
                      ))}
                  </ul>
                )}
                {unread.length > 0 && <p className="fx-hint">Not an address, so left out: {unread.join(", ")}.</p>}
                {adding.length > 0 && <Invitation data={data} message={message} rows={adding} />}
                <div className={styles.formActions}>
                  {data.mail && (
                    <button type="button" className="fx-btn fx-btn-primary" disabled={!adding.length || busy} onClick={() => setPending({ kind: "new", rows: adding })}>
                      <Icon name="send" />
                      <span>{adding.length > 1 ? `Send ${adding.length} invitations` : "Send invitation"}</span>
                    </button>
                  )}
                  <button type="button" className={data.mail ? "fx-btn" : "fx-btn fx-btn-primary"} disabled={!adding.length || busy} onClick={addAndCopy}>
                    <Icon name="link" />
                    <span>{adding.length > 1 ? "Add and get their links" : "Add and copy link"}</span>
                  </button>
                  {tokens.length > 0 && (
                    <button type="button" className="fx-btn fx-btn-ghost" disabled={busy} onClick={cancel}>
                      Cancel
                    </button>
                  )}
                  {!data.mail && <span className="fx-hint">Email isn&apos;t set up here, so copy each person&apos;s link and send it yourself.</span>}
                </div>
              </section>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

