"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { answerOf } from "@/components/shell/answers";
import { Composer as NoteComposer } from "@/packages/brand/react/Composer";
import { Button, Chip } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Message, Thread, ThreadEvent } from "@/packages/brand/react/Conversation";
import { Drawer, DrawerHeader } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { Textarea } from "@/packages/brand/react/inputs";
import { Count } from "@/packages/brand/react/Notice";
import { RowActions } from "@/packages/brand/react/RowActions";
import { toast } from "@/packages/brand/react/Toaster";
import { HEAD } from "@/lib/brand/head";

export interface NoteItem {
  id: string;
  kind: "note" | "ask" | "sent_back" | "outside";
  words: string;
  author: string;
  authorId: string | null;
  byAgent: boolean;
  createdAt: string;
  editedAt: string | null;
  mayEdit: boolean;
  mayDelete: boolean;
  outside?: { resolved: boolean; resolvedBy: string | null; earlierVersion: boolean; mayResolve: boolean };
}

export interface StoryEvent {
  at: string;
  words: string;
}

type Answer = { error?: string; notice?: string };
export interface NoteActions {
  add: (postId: string, input: { words: string; mentionIds: string[] }) => Promise<Answer>;
  edit: (noteId: string, input: { words: string; mentionIds: string[] }) => Promise<Answer>;
  remove: (noteId: string) => Promise<Answer>;
  resolve: (noteId: string, resolved: boolean) => Promise<Answer>;
}

/** By the name the Composer inserted after @. */
const mentioned = (words: string, people: ReadonlyArray<{ id: string; name: string }>) => people.filter((p) => words.includes(`@${p.name}`)).map((p) => p.id);

/** A note is never posted. Opens on load from `/posts/<id>#notes` (the bell's link). */
export function NotesDrawer({ postId, postName, notes, events, people, viewerId, actions }: { postId: string; postName: string; notes: NoteItem[]; events: StoryEvent[]; people: ReadonlyArray<{ id: string; name: string; detail?: string }>; viewerId: string; actions: NoteActions }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [zone, setZone] = useState("UTC");
  const [editing, setEditing] = useState<{ id: string; words: string } | null>(null);
  const [pending, start] = useTransition();
  useEffect(() => {
    setZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
    // On arrival, and when a notice about the post already on screen is pressed (GrowthShell).
    const named = () => {
      if (window.location.hash === "#notes") setOpen(true);
    };
    named();
    window.addEventListener("hashchange", named);
    return () => window.removeEventListener("hashchange", named);
  }, []);
  const count = notes.filter((n) => n.kind === "note" || n.kind === "outside").length;
  const run = (task: () => Promise<Answer>, said: string, after?: () => void) =>
    start(async () => {
      const done = await answerOf(task());
      if (done.error) toast(done.error, { tone: "danger" });
      else {
        after?.();
        toast(said, { tone: "success" });
        router.refresh();
      }
    });

  const story: Array<{ at: string; note?: NoteItem; event?: StoryEvent }> = [
    ...notes.map((n) => ({ at: n.createdAt, note: n })),
    ...events.map((e) => ({ at: e.at, event: e })),
  ].sort((a, b) => a.at.localeCompare(b.at));

  return (
    <>
      <Button variant="ghost" onClick={() => setOpen(true)} aria-label={`Notes${count ? `, ${count}` : ""}`}>
        <Icon name="message-square" /> <span className="growth-cmp-foot-label">Notes</span>
        {count ? <Count value={count} /> : null}
      </Button>
      <Drawer open={open} onClose={() => setOpen(false)} size="sm">
        <DrawerHeader title={`Notes on "${postName}"`} />
        <div className="growth-notes">
          {story.length ? (
            <Thread label={`Notes on ${postName}`} timeZone={zone}>
              {story.map((s) =>
                s.event ? (
                  <ThreadEvent key={`e:${s.at}:${s.event.words}`} time={s.at} timeZone={zone}>
                    {s.event.words}
                  </ThreadEvent>
                ) : s.note?.kind === "outside" ? (
                  <Message key={s.note.id} author={{ id: s.note.id, name: s.note.author, kind: "person" }} time={s.note.createdAt} timeZone={zone}>
                    <span className="growth-notes-body">
                      <span className="growth-stack-tight">
                        <span className="growth-actions">
                          <Chip size="sm" tone="warning">From outside</Chip>
                          {s.note.outside?.resolved ? <Chip size="sm" tone="success">Resolved</Chip> : null}
                        </span>
                        <span className="growth-notes-words">{s.note.words}</span>
                        {s.note.outside?.earlierVersion ? <span className="growth-muted">About an earlier version: the post has changed since.</span> : null}
                        {s.note.outside?.resolved && s.note.outside.resolvedBy ? <span className="growth-muted">Resolved by {s.note.outside.resolvedBy}</span> : null}
                      </span>
                      <RowActions
                        label={`Actions for the comment by ${s.note.author}`}
                        actions={[
                          { label: s.note.outside?.resolved ? "Reopen" : "Resolve", hidden: !s.note.outside?.mayResolve, run: async () => { const d = await answerOf(actions.resolve(s.note!.id, !s.note!.outside?.resolved)); if (!d.error) router.refresh(); return d; }, done: s.note.outside?.resolved ? "Open again." : "Resolved." },
                          { label: "Delete", tone: "danger", hidden: !s.note.mayDelete, confirm: { title: "Delete this comment?", message: "It is gone for good.", confirmLabel: "Delete" }, run: async () => { const d = await answerOf(actions.remove(s.note!.id)); if (!d.error) router.refresh(); return d; }, done: "Comment deleted." },
                        ]}
                      />
                    </span>
                  </Message>
                ) : s.note && s.note.kind !== "note" ? (
                  <ThreadEvent key={s.note.id} time={s.note.createdAt} timeZone={zone}>
                    {s.note.kind === "ask" ? `${s.note.author} asked to publish it${s.note.words ? `: "${s.note.words}"` : ""}` : `${s.note.author} sent it back: "${s.note.words}"`}
                  </ThreadEvent>
                ) : s.note ? (
                  <Message
                    key={s.note.id}
                    author={{ id: s.note.authorId ?? "former", name: s.note.author, kind: s.note.byAgent ? "agent" : "person" }}
                    own={s.note.authorId === viewerId}
                    time={s.note.createdAt}
                    timeZone={zone}
                    edited={!!s.note.editedAt}
                    note
                  >
                    {editing?.id === s.note.id ? (
                      <span className="growth-stack">
                        <Textarea aria-label="The note" value={editing.words} onValueChange={(words) => setEditing({ ...editing, words })} rows={3} maxLength={2000} />
                        <span className="growth-actions">
                          <Button size="sm" variant="secondary" onClick={() => setEditing(null)}>
                            Cancel
                          </Button>
                          <Button size="sm" variant="primary" disabled={pending || !editing.words.trim()} onClick={() => run(() => actions.edit(editing.id, { words: editing.words, mentionIds: mentioned(editing.words, people) }), "Note saved.", () => setEditing(null))}>
                            Save
                          </Button>
                        </span>
                      </span>
                    ) : (
                      <span className="growth-notes-body">
                        <span className="growth-notes-words">{s.note.words}</span>
                        {s.note.mayEdit || s.note.mayDelete ? (
                          <RowActions
                            label={`Actions for the note by ${s.note.author}`}
                            actions={[
                              { label: "Edit", hidden: !s.note.mayEdit, run: () => setEditing({ id: s.note!.id, words: s.note!.words }) },
                              { label: "Delete", tone: "danger", hidden: !s.note.mayDelete, confirm: { title: "Delete this note?", message: "It is gone for good.", confirmLabel: "Delete" }, run: async () => { const d = await answerOf(actions.remove(s.note!.id)); if (!d.error) router.refresh(); return d; }, done: "Note deleted." },
                            ]}
                          />
                        ) : null}
                      </span>
                    )}
                  </Message>
                ) : null,
              )}
            </Thread>
          ) : (
            <EmptyState bare headingLevel={3} title="No notes yet" hint="Leave one for the team: mention someone with @ and they are told." />
          )}
        </div>
        <div className="growth-notes-foot">
          <NoteComposer
            name="note"
            label="A note for the team"
            placeholder="Leave a note for the team"
            people={people}
            attachments={false}
            maxLength={2000}
            audience={`Notes stay in ${HEAD.place}: they are never posted.`}
            onSubmit={async (draft) => {
              const done = await answerOf(actions.add(postId, { words: draft.text, mentionIds: mentioned(draft.text, people) }));
              if (done.error) {
                toast(done.error, { tone: "danger" });
                throw new Error(done.error);
              }
              toast("Note added.", { tone: "success" });
              router.refresh();
            }}
          />
        </div>
      </Drawer>
    </>
  );
}
