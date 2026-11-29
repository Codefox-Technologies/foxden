"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { Checkbox, RadioCards } from "@/packages/brand/react/Choice";
import { Alert } from "@/packages/brand/react/Notice";
import { CopyField } from "@/packages/brand/react/copy";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/packages/brand/react/Dialog";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Field } from "@/packages/brand/react/Form";
import { Select } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { Input, SearchInput, Textarea } from "@/packages/brand/react/inputs";
import { useDebounced } from "@/packages/brand/react/use-debounced";
import { PlusIcon } from "@/components/icons";
import { addable, planInvites } from "@/lib/rooms/invite-plan";
import type { RoomAccessMode } from "@/lib/rooms/rooms";
import type { ShareDoc } from "@/lib/rooms/simple";
import { createRoomAction, shareDocsAction, shareLaterAction, shareNewRoomAction, type ShareDocsState } from "@/app/(app)/rooms/actions";
import { shareAction } from "@/app/(app)/rooms/[id]/people-actions";
import { publishRoomAction } from "@/app/(app)/rooms/[id]/publish-actions";
import { accessOptions, SHARE_LINK_INSTEAD } from "./WhoCanOpen";
import styles from "./rooms.module.css";

/**
 * Sharing a few documents (owner): the short way to a room. Three things are asked, in order: its name
 * and the documents (search and tick), who can open it, then Publish, which ends on the link to copy. The space is
 * never asked, and the room's type only where more than one is offered (lib/rooms/simple.ts). Nothing exists until Publish is pressed: it
 * makes the room with the documents in it (`shareNewRoomAction`) and publishes it with the room's own
 * `publishRoomAction`; people named by email are added with the Share dialog's own `shareAction`.
 */
export interface ShareStart {
  /** The space it was opened from: its documents are listed first, and the room lives there unless a document says otherwise. */
  from?: { id: string; name: string } | null;
  /** A document ticked from the start (a page's "Add to a room"). */
  pageId?: string | null;
  /** "Share this space": the whole space starts ticked, as one choice (the room follows the space); unticked, its documents are ticked one by one. */
  all?: boolean;
  name?: string;
  /** Email is set up here: invitations can be sent, and a company's way in can check addresses. */
  mail: boolean;
}

const kindWord = (kind: string) => (kind === "artifact" ? "Interactive page" : kind === "file" ? "File" : null);
/** Refused documents of one space and one reason, folded into one line where there are several. */
const foldKey = (d: ShareDoc) => `${d.spaceId}\u0000${d.refused}`;
function foldedOf(docs: readonly ShareDoc[]): Map<string, { key: string; count: number; space: string; why: string }> {
  const by = new Map<string, { key: string; count: number; space: string; why: string }>();
  for (const d of docs) if (d.refused) by.set(foldKey(d), { key: foldKey(d), count: (by.get(foldKey(d))?.count ?? 0) + 1, space: d.space || "another space", why: d.refused });
  for (const [k, f] of by) if (f.count < 3) by.delete(k);
  return by;
}
/** A new room has no domain rules and nobody invited yet: the paste is read as the room's People section reads it. */
const NO_RULES = { allowedDomains: [], blockedDomains: [] };

type Done = { roomId: string; access: RoomAccessMode; link: string | null; notice: string | null; links: Array<{ name: string; link: string }>; trouble: string | null };

export function ShareDocumentsFlow({ start, Title, Description }: { start: ShareStart; Title: (p: { children: ReactNode }) => ReactNode; Description: (p: { children: ReactNode }) => ReactNode }) {
  const from = start.from?.id ?? null;
  const [step, setStep] = useState<"documents" | "who">("documents");
  const [name, setName] = useState(start.name ?? "");
  const [q, setQ] = useState("");
  const words = useDebounced(q, 250);
  const [found, setFound] = useState<ShareDocsState | null>(null);
  const [picked, setPicked] = useState<ShareDoc[]>([]);
  // The whole space, kept up to date: what "Share this space" has always made in one press.
  const [whole, setWhole] = useState(!!start.all && !!start.from);
  const [access, setAccess] = useState<RoomAccessMode>("open");
  // The room type, asked only where the organisation offers more than one; the one marked for new rooms comes first (L03).
  const [kind, setKind] = useState<string | null>(null);
  const [domain, setDomain] = useState("");
  const [emails, setEmails] = useState("");
  const [roomId, setRoomId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [busy, run] = useTransition();
  const first = useRef(true);
  // What is ticked decides where the room lives, so the list is read again with it: a document that cannot go in beside it says why.
  const ids = picked.map((p) => p.id).join(",");
  useEffect(() => {
    let live = true;
    const opening = first.current;
    const ticked = opening && start.pageId ? [start.pageId] : ids ? ids.split(",") : [];
    void shareDocsAction(words, ticked, from, opening && !!start.all)
      .catch((): ShareDocsState => ({ error: "The documents could not be read. Check your connection." }))
      .then((got) => {
        if (!live) return;
        first.current = false;
        setFound(got);
        if (!got.ok) return;
        if (opening && start.all) setPicked(got.docs.filter((d) => d.spaceId === from && !d.refused));
        else if (opening && start.pageId) setPicked(got.picked.filter((d) => !d.refused));
        // What was ticked and now cannot go in beside the first document is unticked, and its row says why.
        else setPicked((was) => was.filter((p) => !got.picked.find((d) => d.id === p.id)?.refused));
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the words and what is ticked are what it is read by
  }, [words, ids]);

  const toggle = (doc: ShareDoc, on: boolean) => setPicked((was) => (on ? (was.some((p) => p.id === doc.id) ? was : [...was, doc]) : was.filter((p) => p.id !== doc.id)));
  const docs = found?.ok ? found.docs : [];
  const folded = foldedOf(docs);
  const types = found?.ok ? found.types : [];
  const chosen = types.length > 1 ? (kind ?? types[0]!.kind) : null;
  const plan = planInvites(emails, NO_RULES, []);
  const people = addable(plan);

  const publish = () =>
    run(async () => {
      setError(null);
      try {
        let id = roomId;
        if (!id) {
          const made = await shareNewRoomAction(name, picked.map((p) => p.id), from, whole, chosen);
          if (made.error || !made.roomId) return setError(made.error ?? "Could not make the room.");
          id = made.roomId;
          setRoomId(id);
        }
        const out = await publishRoomAction(id, access, domain);
        if (!out.ok) return setError(out.error);
        let notice: string | null = null;
        let trouble: string | null = null;
        let links: Done["links"] = [];
        if (access === "named" && people.length) {
          const added = await shareAction(id, emails, {}, start.mail ? "send" : "copy");
          if (added.ok) {
            notice = added.notice;
            links = added.links.flatMap((l) => {
              const who = added.added.find((a) => a.id === l.id);
              return who ? [{ name: who.name, link: l.link }] : [];
            });
          } else trouble = added.error;
        }
        setDone({ roomId: id, access, link: out.link, notice, links, trouble });
      } catch {
        setError("That did not go through. Check your connection and press Publish again.");
      }
    });

  // Documents later: the room is made with its name alone and opens, where Add documents waits.
  const later = () =>
    run(async () => {
      const refused = await shareLaterAction(name, from, chosen);
      if (refused?.error) setError(refused.error);
    });

  // Your own page instead: the room is made with its name alone and opens on designing it.
  const design = () =>
    run(async () => {
      const form = new FormData();
      form.set("name", name);
      form.set("for", `space:${found?.ok ? (found.home ?? "") : ""}`);
      form.set("design", "1");
      if (chosen) form.set("preset", chosen);
      const refused = await createRoomAction({}, form);
      if (refused?.error) setError(refused.error);
    });

  if (done)
    return (
      <div className={styles.stack} data-share-step="done">
        <Title>{name} is published</Title>
        {done.link ? (
          <>
            <Description>{done.access === "open" ? "Send this link to whoever it is for. They say who they are and go straight in." : "Send this link to the people at the company. Each confirms their work email to get in."}</Description>
            <CopyField value={done.link} label="The room's link" action="Copy link" buttonClassName="fx-btn fx-btn-primary" />
          </>
        ) : (
          <Description>{done.notice ?? "Only people you name can open it. Add them in the room: each person gets a link of their own."}</Description>
        )}
        {done.links.map((l) => (
          <CopyField key={l.link} value={l.link} label={`${l.name}'s link`} action="Copy link" />
        ))}
        {done.trouble && <Alert tone="warning">The room is published, but nobody was added: {done.trouble} Add them in the room.</Alert>}
        <div className={styles.formActions}>
          <Link className={done.link ? "fx-btn" : "fx-btn fx-btn-primary"} href={`/rooms/${done.roomId}${done.link ? "" : "?panel=share"}`}>
            Open the room
          </Link>
        </div>
      </div>
    );

  if (found?.ok && !found.can)
    return (
      <div className={styles.stack}>
        <Title>New room</Title>
        <EmptyState bare moment="empty" title="Nowhere to share from yet" hint="You share documents from a space whose pages you can edit. Ask a manager of your space to let you edit there." />
      </div>
    );

  if (step === "who")
    return (
      <div className={styles.stack} data-share-step="who">
        <Title>Who can open it?</Title>
        <Description>
          {name}, with {whole ? `all of ${start.from?.name ?? "the space"}` : picked.length === 1 ? picked[0]!.title : `${picked.length} documents`}.
        </Description>
        <RadioCards label="Who can open it" className={styles.accessCards} name="share-access" options={accessOptions({ mail: start.mail, allowed: [] })} value={access} onValueChange={(v) => setAccess(v as RoomAccessMode)} disabled={busy} />
        {access === "open" && <p className="fx-hint">{SHARE_LINK_INSTEAD}</p>}
        {access === "named" && (
          <Field label="Their email addresses" hint={start.mail ? "One on each line. Each person is sent an invitation with a link of their own." : "One on each line. Each person gets a link of their own for you to send."}>
            <Textarea value={emails} onValueChange={setEmails} rows={3} placeholder={"ana@northwind.example\nwillem@northwind.example"} autoComplete="off" spellCheck={false} />
          </Field>
        )}
        {access === "named" && plan.unread.length > 0 && <p className="fx-hint">Not an address, so left out: {plan.unread.join(", ")}.</p>}
        {access === "domain" && (
          <Field label="The company's email domain" hint="The part after the @ in their addresses, such as northwind.example.">
            <Input value={domain} onValueChange={setDomain} placeholder="northwind.example" autoComplete="off" spellCheck={false} />
          </Field>
        )}
        {error && <Alert tone="danger">{error}</Alert>}
        <div className={styles.formActions}>
          <button type="button" className="fx-btn fx-btn-primary" disabled={busy || (access === "domain" && !domain.trim())} onClick={publish} data-autofocus="">
            <Icon name="globe" />
            <span>{access === "named" && people.length && start.mail ? (people.length === 1 ? "Publish and send 1 invitation" : `Publish and send ${people.length} invitations`) : "Publish"}</span>
          </button>
          <button type="button" className="fx-btn fx-btn-ghost" disabled={busy || !!roomId} onClick={() => setStep("documents")}>
            Back
          </button>
        </div>
      </div>
    );

  return (
    <div className={styles.stack} data-share-step="documents">
      <Title>{start.all && start.from ? `Share ${start.from.name}` : "New room"}</Title>
      <Description>{whole ? "People outside your company get one clean page with its documents on it." : "Name it and tick the documents. People outside your company get one clean page with them on it."}</Description>
      <Field label="Name">
        <Input value={name} onValueChange={setName} maxLength={120} autoComplete="off" data-autofocus="" placeholder="Such as Welcome pack" />
      </Field>
      {chosen && (
        <Field label="Room type" hint={types.find((t) => t.kind === chosen)?.says}>
          <Select value={chosen} onChange={(e) => setKind(e.currentTarget.value)} disabled={busy}>
            {types.map((t) => (
              <option key={t.kind} value={t.kind}>{t.name}</option>
            ))}
          </Select>
        </Field>
      )}
      {start.all && start.from && <Checkbox checked={whole} onCheckedChange={setWhole} label={`All of ${start.from.name}`} description="Every document in it, kept up to date as it changes. Untick to choose documents one by one." />}
      {!whole && (
      <div className={styles.shareList}>
        <SearchInput value={q} onValueChange={setQ} placeholder="Search documents by title" aria-label="Search documents by title" autoComplete="off" />
        <div className={styles.shareRows} aria-busy={!found || undefined}>
          {found && !found.ok && <Alert tone="danger">{found.error}</Alert>}
          {found?.ok && !docs.length && <EmptyState bare moment="noMatches" filtered={!!words.trim()} title={words.trim() ? "No document by that name" : "No documents yet"} hint={words.trim() ? "Try another word from its title." : "Write or upload one in a space first."} />}
          {docs.length > 0 && (
            <fieldset className={styles.pickerGroup} aria-label="Documents">
              {docs.filter((d) => !d.refused || !folded.has(foldKey(d))).map((d) => (
                <div key={d.id} className={styles.pickerPage}>
                  <Checkbox checked={picked.some((p) => p.id === d.id)} disabled={!!d.refused} onCheckedChange={(on) => toggle(d, on)} label={d.title} description={[d.refused, d.space, d.format ?? kindWord(d.kind)].filter(Boolean).join(" · ")} />
                </div>
              ))}
              {/* Many documents refused for one reason in one space are one line, not a wall of the same sentence (readiness L30). */}
              {[...folded.values()].map((f) => (
                <p key={f.key} className="fx-hint">
                  {f.count} documents in {f.space}: {f.why}
                </p>
              ))}
            </fieldset>
          )}
        </div>
      </div>
      )}
      {error && <Alert tone="danger">{error}</Alert>}
      <div className={styles.formActions}>
        <button type="button" className="fx-btn fx-btn-primary" disabled={busy || !name.trim() || (!whole && !picked.length)} onClick={() => setStep("who")}>
          Next
        </button>
        <span className="fx-hint" aria-live="polite">
          {/* The first document ticked decides where the room lives: said, so the list re-sorting is no surprise (L30). */}
          {whole ? "The whole space." : picked.length ? `${picked.length === 1 ? "1 document ticked" : `${picked.length} documents ticked`}${picked[0]!.space ? `. The room goes in ${picked[0]!.space}.` : ""}` : "Tick the documents to share."}
        </span>
      </div>
      {!whole && (
      <div className={styles.shareOther}>
        <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost" disabled={busy || !name.trim() || !found?.ok} onClick={later}>
          Add documents later
        </button>
        <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost" disabled={busy || !name.trim() || !found?.ok} onClick={design}>
          Design your own page
        </button>
      </div>
      )}
    </div>
  );
}

const PlainTitle = ({ children }: { children: ReactNode }) => <h2 className="fx-dialog-title">{children}</h2>;
const PlainDescription = ({ children }: { children: ReactNode }) => <p className="fx-hint">{children}</p>;

/** The flow on a page of its own (/rooms/new: from a space, or a page's "Add to a room"). */
export function ShareDocumentsPage({ start }: { start: ShareStart }) {
  return (
    <div className="lib-stack">
      <ShareDocumentsFlow start={start} Title={PlainTitle} Description={PlainDescription} />
    </div>
  );
}

/** The flow as a dialog: New room on the Rooms list, and Share this space. */
export function ShareDocumentsDialog({ start, label = "New room", icon, primary = true }: { start: ShareStart; label?: string; icon?: ReactNode; primary?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger className={primary ? "fx-btn fx-btn-primary" : "fx-btn"}>
        {icon ?? <PlusIcon />}
        <span>{label}</span>
      </DialogTrigger>
      <DialogContent size="md" closeLabel="Close" aria-label={label}>
        {/* Made afresh each time it opens: a flow closed half way starts again. */}
        {open && <ShareDocumentsFlow start={start} Title={DialogTitle} Description={DialogDescription} />}
      </DialogContent>
    </Dialog>
  );
}
