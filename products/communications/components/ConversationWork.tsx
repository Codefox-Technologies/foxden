"use client";
import { useEffect, useState, type FormEvent } from "react";
import { shortDate } from "@codefox/shared/format";
import { WORK_DETAILS_MAX, WORK_TITLE_MAX, type WorkPlaces } from "@codefox/shared/suite/work-messages.ts";
import { api, errorMessage, write } from "@/lib/client/api";
import { usePoll } from "@/lib/client/poll";
import type { ConversationWork, ConversationWorkView } from "@/lib/work/service";
import { Button, Select } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { madeInApp } from "@/packages/brand/react/made-in-app";
import { Alert } from "@/packages/brand/react/Notice";
import { AppAction, AppRecord, FromApp } from "@/packages/brand/react/OtherApp";
import { toastError } from "@/packages/brand/react/Toaster";
import { draftRequestId } from "./MessageComposer";

/** What became of the conversation on the work boards, read again every half minute: a stage moves in hours. */
export function useConversationWork(id: string, headers: Record<string, string>) {
  const [refresh, setRefresh] = useState(0);
  const { data } = usePoll<ConversationWorkView>(`/conversations/${id}/work`, refresh, headers, 30_000, false);
  return { view: data, reload: () => setRefresh((n) => n + 1) };
}

/** "In review, due 9 Jan, with Ruth Calder": where it stands, in the board's own words. */
export function standing({ done, now }: Pick<ConversationWork, "done" | "now">): string {
  if (!now) return done ? "Done" : "";
  return [now.stage ?? (done ? "Done" : ""), !done && now.due ? `due ${shortDate(`${now.due}T12:00:00Z`)}` : "", !done && now.people.length ? `with ${now.people.join(", ")}` : ""].filter(Boolean).join(", ");
}

/** The items made from the conversation, above the reply; a finished one the customer has not heard of asks for the reply. */
export function WorkStrip({ conversationId, contactName, subject, items, headers, reload, reply }: {
  conversationId: string;
  contactName: string;
  /** In the customer's own words: the reply names this, never the title the team gave the item. */
  subject: string;
  items: ConversationWork[];
  headers: Record<string, string>;
  reload: () => void;
  /** Puts these words in the reply box, for the person to change and send. */
  reply: (words: string) => void;
}) {
  if (!items.length) return null;
  const first = contactName.split(" ")[0] || contactName;
  const told = (work: ConversationWork) =>
    write(`/conversations/${conversationId}/work/${work.id}/told`, {}, "POST", headers).then(reload, (error) => toastError("That did not go through", error));
  return (
    <ul className="work-strip" aria-label="Work made from this conversation">
      {items.map((work) => {
        return (
          <li key={work.id}>
            {work.tell ? (
              <Alert
                tone="success"
                action={
                  <>
                    <Button size="sm" onClick={() => reply(`Hi ${first}, about "${subject}": this is done now. Let us know if anything is still not right.`)}>Write to {first}</Button>
                    <Button size="sm" variant="ghost" onClick={() => void told(work)}>{first} knows already</Button>
                  </>
                }
              >
                <FromApp app="sechura" href={work.url}>{work.title}</FromApp> is done. {first} has not been told.
              </Alert>
            ) : (
              <AppRecord app="sechura" size="sm" name={work.title} detail={standing(work)} href={work.url} />
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** "Add to Work": the ask becomes an item on a board, with the customer's words, already filled in. */
export function MakeWork({ conversationId, subject, words, headers, made }: {
  conversationId: string;
  subject: string;
  /** What the customer last wrote. */
  words: string;
  headers: Record<string, string>;
  made: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <AppAction app="sechura" variant="ghost" className="make-work" onClick={() => setOpen(true)}>
        Add to Work
      </AppAction>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          {open && <MakeWorkForm {...{ conversationId, subject, words, headers }} close={() => setOpen(false)} made={made} />}
        </DialogContent>
      </Dialog>
    </>
  );
}

const LAST_BOARD = "culpeo:work-board";
const lastBoard = () => { try { return localStorage.getItem(LAST_BOARD); } catch { return null; } };

type Places = Extract<WorkPlaces, { state: "found" }>;
function MakeWorkForm({ conversationId, subject, words, headers, close, made }: Omit<Parameters<typeof MakeWork>[0], "made"> & { close: () => void; made: () => void }) {
  // One id for the dialog, so a second press after no answer finds the first item and never makes another.
  const [id] = useState(draftRequestId);
  const [places, setPlaces] = useState<Places>();
  const [board, setBoard] = useState("");
  const [title, setTitle] = useState(subject.replace(/\s+/g, " ").trim().slice(0, WORK_TITLE_MAX));
  const [details, setDetails] = useState(words.slice(0, WORK_DETAILS_MAX));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    api<Places>(`/conversations/${conversationId}/work/places`, { headers }).then(
      (found) => {
        if (!live) return;
        const last = lastBoard();
        setPlaces(found);
        setBoard(found.suggested ?? found.boards.find((b) => b.id === last)?.id ?? "");
      },
      (failure) => live && setError(errorMessage(failure)),
    );
    return () => { live = false; };
    // `headers` is rebuilt every render; the boards are read once for each time the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !board || !title.trim()) return;
    setBusy(true);
    setError("");
    try {
      const item = await write<{ url: string }>(`/conversations/${conversationId}/work`, { id, boardId: board, title: title.trim(), details: details.trim() }, "POST", headers);
      try { localStorage.setItem(LAST_BOARD, board); } catch { /* The next one starts from the first board. */ }
      madeInApp({ app: "sechura", says: `On ${places?.boards.find((b) => b.id === board)?.name ?? "the board"}. You hear here when it is done.`, name: title.trim(), href: item.url });
      made();
      close();
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(false);
    }
  }
  const none = places && !places.boards.length;
  return (
    <form onSubmit={submit} className="make-work-form">
      <DialogTitle>Add to Work</DialogTitle>
      {error && <Alert tone="danger" live="assertive">{error}</Alert>}
      {none && <Alert>There is no board you can add to with a title alone. Make one in Work first.</Alert>}
      <Field label="Board">
        <Select value={board} disabled={!places?.boards.length} onChange={(event) => setBoard(event.target.value)}>
          {!board && <option value="">{places?.boards.length ? "Choose a board" : places || error ? "No boards" : "Reading your boards"}</option>}
          {places?.boards.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </Select>
      </Field>
      <Field label="What needs doing">
        <Input value={title} maxLength={WORK_TITLE_MAX} required onChange={(event) => setTitle(event.target.value)} />
      </Field>
      <Field label="Details" hint="For the team, with a link back to this conversation.">
        <Textarea rows={5} value={details} maxLength={WORK_DETAILS_MAX} onChange={(event) => setDetails(event.target.value)} />
      </Field>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={close}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={busy || !board || !title.trim()}>{busy ? "Adding" : "Add to Work"}</Button>
      </DialogFooter>
    </form>
  );
}
