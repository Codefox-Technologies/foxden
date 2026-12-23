"use client";

import { attempt } from "@/lib/ui/attempt";
import { LoadFailed } from "@/components/ui/LoadFailed";
import { Chip } from "@/packages/brand/react/controls";
import { WritingPresence } from "@/components/live/Presence";

import { useEffect, useId, useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { NESTED } from "./nested";
import {
  AtSign, Bold, Code, Eye, Globe, History, Italic, Link as LinkIcon, List, ListChecks, ListOrdered, MessageSquare, MoreHorizontal, Paperclip, Pencil, Pin, PinOff,
  Quote, SmilePlus, Strikethrough, Trash2, X,
} from "lucide-react";
import type { MentionCandidate } from "@/lib/core/card/comments";
import type { Id } from "@/lib/core/types";
import type { Reaction, RevisionView, UpdateView, UpdatesView } from "@/lib/core/card/updates";
import { commentAction, mentionCandidatesAction, updateAction, updateHistoryAction } from "@/app/(work)/actions";
import { formatDateTime, formatRelativeTime } from "@codefox/shared/format/index.ts";
import { toast } from "@/packages/brand/react/Toaster";
import { useDebounced } from "@/packages/brand/react/use-debounced";
import { SUBMIT_CHORD_ARIA, SubmitChordHint, useChordFormSubmit } from "@/packages/brand/react/submit-chord";
import { safeSession } from "@/packages/brand/react/storage";
import { Avatar } from "@/packages/brand/react/Avatar";
import { AgentTag, Face } from "@/components/people/Who";
import { Menu, MenuContent, MenuItem, MenuTrigger, Popover, PopoverContent, PopoverTrigger, Tooltip } from "@/packages/brand/react/Popover";
import { useFileDrop } from "@/components/dnd/files";
import { Dialog, DialogContent, DialogFooter, DialogTitle, DialogClose, useConfirm } from "@/packages/brand/react/Dialog";
import { Segmented } from "@/packages/brand/react/Filter";
import { ICON_SM } from "@/components/ui/icons";
import { AiMark } from "@/components/automations/AiFlow";
import { EmptyState } from "@/packages/brand/react/feedback";
import { attachFiles } from "./Files";

/** Updates are rendered from the server's sanitised HTML. After every write the card reloads. */

export const REACTION_GLYPH: Record<Reaction, { glyph: string; name: string }> = {
  thumbs_up: { glyph: "👍", name: "Thumbs up" }, heart: { glyph: "❤️", name: "Heart" }, party: { glyph: "🎉", name: "Party" },
  laugh: { glyph: "😄", name: "Laugh" }, wow: { glyph: "😮", name: "Wow" }, sad: { glyph: "😢", name: "Sad" },
  eyes: { glyph: "👀", name: "Looking" }, done: { glyph: "✅", name: "Done" },
};
const REPLIES_SHOWN = 3;
const MENTION_RE = /<@([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})>/gi;

export const readableMentions = (body: string, names: ReadonlyMap<Id, string>) => body.replace(MENTION_RE, (_, id: string) => `@${names.get(id.toLowerCase()) ?? "someone"}`);

export function Updates({ recordId, me, data, names, agents = NO_AGENTS, archived, onChanged }: {
  recordId: Id;
  /** The signed-in person, whose unsent update this tab keeps (never another account's). */
  me: Id;
  data: UpdatesView; names: Map<Id, string>;
  agents?: ReadonlySet<Id>;
  archived: boolean; onChanged: () => void;
}) {
  const pinned = data.pinnedId ? data.updates.find((u) => u.id === data.pinnedId) ?? null : null;
  const rest = data.updates.filter((u) => u.id !== data.pinnedId);
  const all = new Map(names);
  for (const u of data.updates) { all.set(u.authorId, u.authorName); for (const r of u.replies) all.set(r.authorId, r.authorName); }

  // An update shows at once, marked as sending, until the feed reloads with it (or the post is refused).
  const [sending, setSending] = useState<Array<{ key: number; body: string; visibility: "internal" | "client" }>>([]);
  const seq = useRef(0);
  const count = data.updates.length;
  const lastCount = useRef(count);
  useEffect(() => { if (count !== lastCount.current) { lastCount.current = count; setSending([]); } }, [count]);
  async function post(body: string, visibility: "internal" | "client", parentId?: Id): Promise<boolean> {
    const key = ++seq.current;
    if (!parentId) setSending((xs) => [{ key, body, visibility }, ...xs]);
    const res = await attempt(commentAction({ recordId, body, visibility, ...(parentId ? { parentId } : {}) }));
    if (!res.ok) { setSending((xs) => xs.filter((x) => x.key !== key)); toast(res.error ?? "The update wasn't posted.", { tone: "danger" }); return false; }
    setTimeout(() => setSending((xs) => xs.filter((x) => x.key !== key)), 10_000); // the reload normally replaces it long before
    onChanged();
    return true;
  }
  const known = useRef<Set<Id> | null>(null);
  const fresh = new Set<Id>();
  if (known.current) for (const u of data.updates) if (!known.current.has(u.id)) fresh.add(u.id);
  useEffect(() => { known.current = new Set(data.updates.map((u) => u.id)); }, [data.updates]);
  const ctx: ItemCtx = { recordId, me, data, names: all, agents, post, onChanged, fresh };

  return (
    <div className="wl-comments sx-updates">
      {!archived && data.canComment && (
        <Composer recordId={recordId} names={all} agents={agents} label="Write an update" submitLabel="Post update" withVisibility attachable
          draftKey={`sechura:update-draft:${me}:${recordId}`} placeholder="Write an update. Type @ to mention someone, or drop in a file."
          onSubmit={(body, visibility) => post(body, visibility)} />
      )}
      {pinned && (
        <section className="sx-pinned" aria-label="Pinned update">
          <div className="sx-pinned-label"><Pin {...ICON_SM} aria-hidden />Pinned</div>
          <UpdateItem u={pinned} ctx={ctx} isPinned />
        </section>
      )}
      {sending.map((x) => (
        <article key={x.key} className="sx-post sx-sending" aria-label="Your update, sending" aria-busy="true">
          <Face name="You" size="sm" />
          <div className="sx-post-main">
            <div className="wl-feed-line sx-update-head">
              <strong>You</strong><span className="wl-muted">· sending…</span>
              {x.visibility === "client" && <Chip tone="quiet" className="sx-post-badge">Visible to client</Chip>}
            </div>
            <p className="wl-comment-body sx-sending-body">{readableMentions(x.body, all)}</p>
          </div>
        </article>
      ))}
      {rest.length ? (
        <ol className="wl-feed sx-posts">
          {rest.map((u) => <li key={u.id} className={fresh.has(u.id) ? "sx-arrive" : undefined}><UpdateItem u={u} ctx={ctx} isPinned={false} /></li>)}
        </ol>
      ) : !pinned && !sending.length ? (
        <div className="sx-posts-empty">
          <EmptyState bare headingLevel={3} title="No updates yet"
            hint={!archived && data.canComment ? "Write the first one: what changed, what happens next, and @ whoever should know." : "Nobody has written on this item yet."} />
        </div>
      ) : null}
    </div>
  );
}

const NO_AGENTS: ReadonlySet<Id> = new Set();

export function FromClient() {
  return <Chip tone="accent" className="sx-post-badge sx-badge-client" title="Written by a contact at the client, in the client portal" icon={<Globe size={12} strokeWidth={2} />}>From the client</Chip>;
}

interface ItemCtx {
  recordId: Id; me: Id; data: UpdatesView; names: Map<Id, string>; agents: ReadonlySet<Id>;
  post: (body: string, visibility: "internal" | "client", parentId?: Id) => Promise<boolean>;
  onChanged: () => void;
  /** Ids that arrived after the card opened. */
  fresh: ReadonlySet<Id>;
}

async function change(input: Parameters<typeof updateAction>[0], ctx: ItemCtx, failure: string): Promise<boolean> {
  const res = await attempt(updateAction(input));
  if (!res.ok) { toast(res.error ?? failure, { tone: "danger" }); return false; }
  ctx.onChanged();
  return true;
}

function UpdateItem({ u, ctx, isPinned, reply = false }: { u: UpdateView; ctx: ItemCtx; isPinned: boolean; reply?: boolean }) {
  const [editing, setEditing] = useState(false);
  const [replying, setReplying] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [history, setHistory] = useState(false);
  const confirm = useConfirm();
  const { data } = ctx;
  const deleted = !!u.deletedAt;
  // Closing the reply box or the edit puts the keyboard back on what opened it.
  const self = useRef<HTMLElement>(null);
  const replyButton = useRef<HTMLButtonElement>(null);
  const back = (to: () => HTMLElement | null | undefined) => requestAnimationFrame(() => {
    const now = document.activeElement;
    if (!now || now === document.body || !now.isConnected) to()?.focus({ preventScroll: true });
  });
  const toMenu = () => self.current?.querySelector<HTMLElement>(":scope > .sx-post-main > .sx-update-head .sx-update-more");
  const endEdit = () => { setEditing(false); back(toMenu); };
  const endReply = () => { setReplying(false); back(() => replyButton.current); };

  function onBodyClick(e: MouseEvent<HTMLDivElement>) {
    const box = (e.target as HTMLElement).closest("input[data-task]") as HTMLInputElement | null;
    if (!box) return;
    e.preventDefault();
    if (!data.canComment) return;
    void change({ op: "tick", commentId: u.id, index: Number(box.dataset.task), done: !box.hasAttribute("checked") }, ctx, "That item wasn't ticked.");
  }

  async function remove() {
    if (!(await confirm({ title: "Delete this update?", message: "Everyone will see that it was deleted. Its replies stay.", confirmLabel: "Delete" }))) return;
    // Its menu goes with it (a deleted update has none): the keyboard moves to the card first, not to the page.
    if (await change({ op: "delete", commentId: u.id }, ctx, "The update wasn't deleted.")) self.current?.closest<HTMLElement>("article.sx-rec")?.focus({ preventScroll: true });
  }

  const replies = u.replies;
  /** A reply being written waits here, so Escape or a closed card never loses it. */
  const replyDraft = `sechura:reply-draft:${ctx.me}:${u.id}`;
  const hidden = expanded ? 0 : Math.max(0, replies.length - REPLIES_SHOWN);
  const menu = !deleted && (u.canEdit || u.canDelete || (!reply && data.canPin) || data.canSeeHistory);

  return (
    <article ref={self} className={`sx-post sx-update${reply ? " sx-reply" : ""}${u.aiDraft ? " sx-update-ai" : ""}`} aria-label={`${reply ? "Reply" : "Update"} from ${u.authorName}`}>
      <Face name={u.authorName} agent={ctx.agents.has(u.authorId)} size={reply ? "xs" : "sm"} />
      <div className="sx-post-main">
        <div className="wl-feed-line sx-update-head">
          <strong>{u.authorName}</strong>{ctx.agents.has(u.authorId) && <AgentTag compact={reply} />}
          <span className="wl-muted" title={formatDateTime(u.createdAt)}>· {formatRelativeTime(u.createdAt, { dateAfterDays: 7 })}</span>
          {u.editedAt && !deleted && <span className="wl-muted sx-edited" title={`Edited ${formatDateTime(u.editedAt)}`}>· edited</span>}
          {u.fromClient
            ? <FromClient />
            : u.visibility === "client" && !reply && <Chip tone="quiet" className="sx-post-badge">Visible to client</Chip>}
          {/* Internal only; its links point nowhere off this origin. */}
          {u.aiDraft && <span className="sx-post-badge"><AiMark label="AI draft" /></span>}
          <span className="wl-spacer" />
          {menu && (
            <Menu>
              <MenuTrigger className="sx-icon-btn sx-update-more" aria-label="More update actions" title="More"><MoreHorizontal {...ICON_SM} aria-hidden /></MenuTrigger>
              <MenuContent align="end">
                {!reply && data.canPin && (isPinned
                  ? <MenuItem onSelect={() => void change({ op: "unpin", recordId: ctx.recordId }, ctx, "It wasn't unpinned.")}><PinOff {...ICON_SM} aria-hidden />Unpin</MenuItem>
                  : <MenuItem onSelect={() => void change({ op: "pin", commentId: u.id }, ctx, "It wasn't pinned.")}><Pin {...ICON_SM} aria-hidden />Pin to top</MenuItem>)}
                {u.canEdit && <MenuItem onSelect={() => setEditing(true)}><Pencil {...ICON_SM} aria-hidden />Edit</MenuItem>}
                {data.canSeeHistory && <MenuItem onSelect={() => setHistory(true)}><History {...ICON_SM} aria-hidden />Edit history</MenuItem>}
                {u.canDelete && <MenuItem tone="danger" onSelect={() => void remove()}><Trash2 {...ICON_SM} aria-hidden />Delete</MenuItem>}
              </MenuContent>
            </Menu>
          )}
        </div>
        {deleted ? <p className="wl-muted sx-deleted">This update was deleted.</p>
          : editing ? (
            <Composer recordId={ctx.recordId} names={ctx.names} agents={ctx.agents} label="Edit update" submitLabel="Save" initial={u.body} autoFocus
              onCancel={endEdit}
              onSubmit={async (body) => {
                const ok = await change({ op: "edit", commentId: u.id, body }, ctx, "The update wasn't saved.");
                if (ok) endEdit();
                return ok;
              }} />
          ) : (
            // Server-rendered and sanitised (lib/core/card/format.ts): an allow-list, no raw HTML from a body.
            <div className={`wl-comment-body sx-update-body${data.canComment ? " sx-can-tick" : ""}`} onClick={onBodyClick}
              dangerouslySetInnerHTML={{ __html: u.html }} />
          )}
        {!deleted && (
          <div className="sx-update-foot">
            {u.reactions.map((r) => (
              <Tooltip key={r.emoji} content={r.people.length ? r.people.map((p) => p.name).join(", ") : `${r.count}`}>
                <button type="button" className="sx-reaction" aria-pressed={r.mine} disabled={!data.canComment}
                  aria-label={`${REACTION_GLYPH[r.emoji].name}: ${r.count}${r.people.length ? ` (${r.people.map((p) => p.name).join(", ")})` : ""}`}
                  onClick={() => void change({ op: "react", commentId: u.id, emoji: r.emoji }, ctx, "That reaction didn't stick.")}>
                  <span aria-hidden>{REACTION_GLYPH[r.emoji].glyph}</span>{r.count}
                </button>
              </Tooltip>
            ))}
            {data.canComment && (
              <Menu>
                <MenuTrigger className="sx-icon-btn sx-react-btn" aria-label="Add a reaction" title="React"><SmilePlus {...ICON_SM} aria-hidden /></MenuTrigger>
                <MenuContent className="sx-reaction-menu" align="start">
                  {(Object.keys(REACTION_GLYPH) as Reaction[]).map((e) => (
                    <MenuItem key={e} aria-label={REACTION_GLYPH[e].name} title={REACTION_GLYPH[e].name}
                      onSelect={() => void change({ op: "react", commentId: u.id, emoji: e }, ctx, "That reaction didn't stick.")}>
                      <span aria-hidden>{REACTION_GLYPH[e].glyph}</span>
                    </MenuItem>
                  ))}
                </MenuContent>
              </Menu>
            )}
            {!reply && data.canComment && (
              <button ref={replyButton} type="button" className="fx-btn fx-btn-ghost fx-btn-xs sx-reply-btn" aria-expanded={replying} onClick={() => setReplying((r) => !r)}>
                <MessageSquare {...ICON_SM} aria-hidden />Reply
              </button>
            )}
            <span className="wl-spacer" />
            {u.seenBy && u.seenBy.length > 0 && <SeenBy people={u.seenBy} />}
          </div>
        )}
        {(replies.length > 0 || replying) && (
          <div className="sx-thread">
            {hidden > 0 && (
              <button type="button" className="fx-btn fx-btn-ghost fx-btn-xs sx-thread-more" onClick={() => setExpanded(true)}>
                Show {hidden} more {hidden === 1 ? "reply" : "replies"}
              </button>
            )}
            {replies.length > 0 && (
              <ol className="sx-replies" aria-label="Replies">
                {replies.slice(hidden).map((r) => <li key={r.id}><UpdateItem u={r} ctx={ctx} isPinned={false} reply /></li>)}
              </ol>
            )}
            {replying && (
              <Composer recordId={ctx.recordId} names={ctx.names} agents={ctx.agents} label="Reply" submitLabel="Reply" autoFocus compact draftKey={replyDraft} clientSees={u.visibility === "client"}
                placeholder={`Reply to ${u.authorName}…`} onCancel={endReply}
                onSubmit={async (body) => {
                  const ok = await ctx.post(body, u.visibility, u.id);
                  if (ok) { safeSession.remove(replyDraft); endReply(); setExpanded(true); }
                  return ok;
                }} />
            )}
          </div>
        )}
      </div>
      {history && <HistoryDialog names={ctx.names} commentId={u.id} onClose={() => setHistory(false)} />}
    </article>
  );
}

function SeenBy({ people }: { people: UpdateView["seenBy"] & object }) {
  return (
    <Popover>
      <PopoverTrigger className="sx-seen" aria-label={`Seen by ${people.length}`} title="Who has opened this since it was posted">
        <Eye {...ICON_SM} aria-hidden />{people.length}
      </PopoverTrigger>
      <PopoverContent className="sx-seen-list" align="end" aria-label="Seen by">
        <p className="sx-seen-title">Opened since this was posted</p>
        {people.length ? (
          <ul>{people.map((p) => <li key={p.id}><Avatar name={p.name} size="xs" />{p.name}</li>)}</ul>
        ) : <p className="wl-muted">Nobody yet.</p>}
      </PopoverContent>
    </Popover>
  );
}

function HistoryDialog({ commentId, names, onClose }: { commentId: Id; names: Map<Id, string>; onClose: () => void }) {
  const [state, setState] = useState<{ current: string | null; revisions: RevisionView[] } | string | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    setState(null);
    void attempt(updateHistoryAction(commentId)).then((res) => setState(res.ok && res.data ? res.data : res.error ?? "Couldn't load the history."));
  }, [commentId, tries]);
  const label = { edited: "Before an edit by", ticked: "Before a checklist tick by", deleted: "Deleted by" } as const;
  return (
    <Dialog open onClose={onClose}>
      <DialogContent {...NESTED} aria-label="Edit history" size="lg">
        <DialogTitle>Edit history</DialogTitle>
        {state === null ? <p className="wl-muted" role="status">Loading…</p>
          : typeof state === "string" ? <LoadFailed what="The history" why={state} onRetry={() => setTries((n) => n + 1)} />
          : (
            <ol className="sx-history">
              <li><div className="sx-history-head">Now</div><pre className="sx-history-body">{state.current === null ? "(deleted)" : readableMentions(state.current, names)}</pre></li>
              {state.revisions.map((r, i) => (
                <li key={i}>
                  <div className="sx-history-head">{label[r.action]} {r.byName} · <span title={formatDateTime(r.at)}>{formatRelativeTime(r.at, { dateAfterDays: 7 })}</span></div>
                  <pre className="sx-history-body">{readableMentions(r.body, names)}</pre>
                </li>
              ))}
              {!state.revisions.length && <li className="wl-muted">Never edited.</li>}
            </ol>
          )}
        <DialogFooter><DialogClose className="fx-btn">Close</DialogClose></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type Wrap = { kind: "wrap"; before: string; after: string; placeholder: string } | { kind: "line"; prefix: string | ((i: number) => string) };
const TOOLS: Array<{ name: string; icon: ReactNode; keys?: string; act: Wrap }> = [
  { name: "Bold", icon: <Bold {...ICON_SM} />, keys: "b", act: { kind: "wrap", before: "**", after: "**", placeholder: "bold" } },
  { name: "Italic", icon: <Italic {...ICON_SM} />, keys: "i", act: { kind: "wrap", before: "_", after: "_", placeholder: "italic" } },
  { name: "Strikethrough", icon: <Strikethrough {...ICON_SM} />, act: { kind: "wrap", before: "~~", after: "~~", placeholder: "struck" } },
  { name: "Code", icon: <Code {...ICON_SM} />, act: { kind: "wrap", before: "`", after: "`", placeholder: "code" } },
  { name: "Link", icon: <LinkIcon {...ICON_SM} />, keys: "k", act: { kind: "wrap", before: "[", after: "](https://)", placeholder: "text" } },
  { name: "Bulleted list", icon: <List {...ICON_SM} />, act: { kind: "line", prefix: "- " } },
  { name: "Numbered list", icon: <ListOrdered {...ICON_SM} />, act: { kind: "line", prefix: (i) => `${i + 1}. ` } },
  { name: "Checklist", icon: <ListChecks {...ICON_SM} />, act: { kind: "line", prefix: "- [ ] " } },
  { name: "Quote", icon: <Quote {...ICON_SM} />, act: { kind: "line", prefix: "> " } },
];
const isMac = () => typeof navigator !== "undefined" && /Mac|iP(hone|ad|od)/.test(navigator.platform);

function readDraft(key: string): { text: string; picked: Array<[string, Id]> } | null {
  try {
    const d = JSON.parse(safeSession.get(key) ?? "null") as { text?: unknown; picked?: unknown } | null;
    return d && typeof d.text === "string" ? { text: d.text, picked: Array.isArray(d.picked) ? (d.picked as Array<[string, Id]>) : [] } : null;
  } catch {
    return null;
  }
}

/**
 * What is sent: each picked "@Name" as its token. The longest name first and whole names only, because
 * "@Ann" also begins "@Ann Smith" and "@Annie", and the token decides who is told.
 */
function withTokens(text: string, picked: ReadonlyMap<string, Id>): string {
  return [...picked].sort(([a], [b]) => b.length - a.length).reduce((body, [name, id]) =>
    body.split(name).reduce((out, rest) => `${out}${/^[\p{L}\p{N}]/u.test(rest) ? name : `<@${id}>`}${rest}`), text);
}

function keepDraft(key: string, text: string, picked: Iterable<[string, Id]>) {
  if (text.trim()) safeSession.set(key, JSON.stringify({ text, picked: [...picked] }));
  else safeSession.remove(key);
}

/** `<@id>` tokens as "@Name" for editing, remembering which name stands for which id. */
function toEditable(body: string, names: Map<Id, string>, picked: Map<string, Id>): string {
  return body.replace(MENTION_RE, (whole, id: string) => {
    const name = names.get(id.toLowerCase());
    if (!name) return whole;
    picked.set(`@${name}`, id.toLowerCase());
    return `@${name}`;
  });
}

function Composer({ recordId, names, agents = NO_AGENTS, label, submitLabel, placeholder, initial = "", withVisibility = false, attachable = false, autoFocus = false, compact = false, draftKey, clientSees = false, onSubmit, onCancel }: {
  recordId: Id; names: Map<Id, string>; agents?: ReadonlySet<Id>; label: string; submitLabel: string; placeholder?: string; initial?: string;
  withVisibility?: boolean; autoFocus?: boolean; compact?: boolean;
  /** This tab's session holds an unsent update here, so closing the card or a reload never loses it. */
  draftKey?: string;
  /** A reply in a thread the client sees, which they see too. */
  clientSees?: boolean;
  attachable?: boolean;
  onSubmit: (body: string, visibility: "internal" | "client") => Promise<boolean>;
  onCancel?: () => void;
}) {
  const [saved] = useState(() => (draftKey ? readDraft(draftKey) : null));
  const picked = useRef(new Map<string, Id>(saved?.picked ?? [])); // "@Name" → id, for the tokens sent
  const [text, setText] = useState(() => saved?.text ?? toEditable(initial, names, picked.current));
  useEffect(() => {
    if (draftKey) keepDraft(draftKey, text, picked.current);
  }, [draftKey, text]);
  const [visibility, setVisibility] = useState<"internal" | "client">("internal");
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const el = area.current;
    if (autoFocus && el) el.setSelectionRange(el.value.length, el.value.length);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // The box opens out once there is something in it, not on focus: growing under a press moved the "Client can
  // see" choice away before its release, so the click was lost and the update went out as team only.
  const drop = useFileDrop(!!attachable, (files) => void attach(files));
  const over = drop.over;
  const open = !attachable || !!text || uploading > 0 || over;
  const [caret, setCaret] = useState(text.length);
  const [candidates, setCandidates] = useState<MentionCandidate[]>([]);
  const [activeMention, setActiveMention] = useState(0);
  const mentionList = useId();
  useEffect(() => { if (candidates.length) document.getElementById(mentionList)?.scrollIntoView({ block: "nearest" }); }, [candidates, mentionList]);
  const query = /(?:^|\s)@([^\s@]{0,40})$/.exec(text.slice(0, caret))?.[1] ?? null;
  const settled = useDebounced(query, 150);
  useEffect(() => {
    if (settled === null || query !== settled) return void setCandidates([]);
    let live = true;
    void attempt(mentionCandidatesAction(recordId, settled)).then((res) => {
      if (!live) return;
      // Reset with the new list. A later effect can undo the first arrow key.
      setActiveMention(0);
      setCandidates(res.ok && res.data ? res.data : []);
    });
    return () => { live = false; };
  }, [query, settled, recordId]);
  const chord = useChordFormSubmit(!busy && !uploading && !!text.trim());

  function pick(c: MentionCandidate) {
    if (query === null) return;
    picked.current.set(`@${c.name}`, c.id);
    // Only the query up to the caret belongs to this mention. Keep the rest of the draft.
    const start = caret - query.length - 1;
    const insert = `@${c.name}${/^\s/.test(text.slice(caret)) ? "" : " "}`;
    const end = start + insert.length;
    replace(start, caret, insert, [end, end]);
    setCandidates([]);
  }

  /** Replaces the selection, keeping the textarea's own undo where the browser allows it. */
  function replace(start: number, end: number, insert: string, select: [number, number]) {
    const el = area.current!;
    el.focus();
    el.setSelectionRange(start, end);
    // An empty insertion is a delete: insertText with "" is a no-op in some engines.
    const ok = typeof document !== "undefined" && (insert ? document.execCommand?.("insertText", false, insert) : document.execCommand?.("delete"));
    const next = ok ? el.value : el.value.slice(0, start) + insert + el.value.slice(end);
    setText(next);
    setCaret(select[0]);
    // insertText already leaves the caret after the insertion; only a different selection (a wrapped
    // placeholder to type over) is set. When the browser inserted the text itself, the value React holds
    // is the same, so the selection is set at once: a frame later it landed after the next keys typed
    // (a busy machine) and scrambled them. Only the fallback, where React writes the value, waits a frame.
    const caret = start + insert.length;
    if (ok) { if (select[0] !== caret || select[1] !== caret) el.setSelectionRange(select[0], select[1]); }
    else requestAnimationFrame(() => el.setSelectionRange(select[0], select[1]));
  }

  function apply(act: Wrap) {
    const el = area.current;
    if (!el) return;
    const { selectionStart: s, selectionEnd: e, value } = el;
    if (act.kind === "wrap") {
      const inner = value.slice(s, e) || act.placeholder;
      replace(s, e, `${act.before}${inner}${act.after}`, [s + act.before.length, s + act.before.length + inner.length]);
      return;
    }
    const lineStart = value.lastIndexOf("\n", s - 1) + 1;
    const lineEnd = value.indexOf("\n", e) === -1 ? value.length : value.indexOf("\n", e);
    const lines = value.slice(lineStart, lineEnd).split("\n");
    const out = lines.map((l, i) => `${typeof act.prefix === "function" ? act.prefix(i) : act.prefix}${l}`).join("\n");
    replace(lineStart, lineEnd, out, [lineStart + out.length, lineStart + out.length]);
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (candidates.length > 0 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const n = candidates.length;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setActiveMention((i) => (i + (e.key === "ArrowDown" ? 1 : n - 1)) % n); return; }
      if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey) { e.preventDefault(); pick(candidates[Math.min(activeMention, n - 1)]!); return; }
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setCandidates([]); return; }
    }
    if ((isMac() ? e.metaKey : e.ctrlKey) && !e.shiftKey && !e.altKey) {
      const tool = TOOLS.find((t) => t.keys === e.key.toLowerCase());
      if (tool) { e.preventDefault(); apply(tool.act); return; }
    }
    if (e.key === "Escape" && onCancel) { e.preventDefault(); e.stopPropagation(); onCancel(); return; }
    // Escape in an update being written leaves the box and keeps the words; it never closes the card under them.
    if (e.key === "Escape" && text.trim()) {
      e.preventDefault(); e.stopPropagation();
      e.currentTarget.blur();
      e.currentTarget.closest<HTMLElement>("article.sx-rec")?.focus({ preventScroll: true });
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const el = e.currentTarget;
      const { selectionStart: s, value } = el;
      if (s !== el.selectionEnd) return;
      const lineStart = value.lastIndexOf("\n", s - 1) + 1;
      const line = value.slice(lineStart, s);
      const m = /^(\s*)(- \[[ xX]\] |[-*] |(\d{1,6})[.)] |> )(.*)$/.exec(line);
      if (!m) return;
      e.preventDefault();
      if (!m[4]!.trim()) { replace(lineStart, s, "", [lineStart, lineStart]); return; }
      const next = m[3] ? `${Number(m[3]) + 1}. ` : m[2]!.startsWith("- [") ? "- [ ] " : m[2]!;
      const insert = `\n${m[1]}${next}`;
      replace(s, s, insert, [s + insert.length, s + insert.length]);
    }
  }

  async function attach(files: File[]) {
    for (const file of files) {
      const image = file.type.startsWith("image/");
      const name = !image || (file.name && file.name !== "image.png") ? file.name : `pasted-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.${file.type.split("/")[1] ?? "png"}`;
      setUploading((n) => n + 1);
      const [f] = await attachFiles(recordId, [new File([file], name, { type: file.type })]);
      setUploading((n) => n - 1);
      if (!f) continue;
      if (!image) { toast(`${f.name} attached. It's under Files.`, { tone: "success" }); continue; }
      const el = area.current!;
      const tag = `![${f.name.replace(/[[\]]/g, "")}](file:${f.id})`;
      replace(el.selectionStart, el.selectionEnd, tag, [el.selectionStart + tag.length, el.selectionStart + tag.length]);
    }
  }

  async function onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const files = [...e.clipboardData.files].filter((f) => f.type.startsWith("image/"));
    if (!files.length) return;
    e.preventDefault();
    await attach(files);
  }


  function mention() {
    const el = area.current;
    if (!el) return;
    const before = el.value.slice(0, el.selectionStart);
    const at = before && !/\s$/.test(before) ? " @" : "@";
    replace(el.selectionStart, el.selectionEnd, at, [el.selectionStart + at.length, el.selectionStart + at.length]);
  }

  const images = [...text.matchAll(/!\[([^\]]*)\]\(file:([0-9a-f-]{36})\)/g)].map((m) => ({ tag: m[0], name: m[1] ?? "", id: m[2]! }));

  async function submit() {
    let body = text.trim();
    if (!body) return;
    body = withTokens(body, picked.current);
    // The main composer empties at once (the update shows as sending); a refusal puts the words back.
    const typed = text;
    setBusy(true);
    if (attachable) setText("");
    const ok = await onSubmit(body, visibility);
    setBusy(false);
    // What is in the box now was typed since the post: it is the next update. A post keeps it and its mentions; a
    // refusal puts the words that failed back in front of it.
    const since = attachable ? area.current?.value ?? "" : "";
    // Posted, the box goes back to Team only, so the next note is never sent to the client because the last one
    // was.
    if (ok) { setText(since); if (!since.trim()) picked.current.clear(); setVisibility("internal"); }
    // The button can't be pressed while it sends, nor on an empty box: focus goes back to the box.
    if (document.activeElement === document.body) area.current?.focus({ preventScroll: true });
    else if (attachable && area.current) setText(since.trim() ? `${typed}\n\n${since}` : typed);
    else if (draftKey) {
      // The card was closed, or stepped on, while it was sending: its box is gone, so the words wait as the draft.
      const now = readDraft(draftKey);
      if (attachable || !now) keepDraft(draftKey, now ? `${typed}\n\n${now.text}` : typed, [...(now?.picked ?? []), ...picked.current]);
    }
  }

  return (
    <form ref={drop.ref} className={`wl-comment-form sx-composer${compact ? " sx-composer-compact" : ""}`} data-open={open || undefined}
      data-ready={drop.ready || undefined} data-over={over || undefined} onKeyDown={chord}
      onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <div className="sx-composer-box">
        {open && (
          <div className="sx-format-bar" role="toolbar" aria-label="Formatting">
            {TOOLS.map((t) => (
              <Tooltip key={t.name} content={t.keys ? `${t.name} (${isMac() ? "⌘" : "Ctrl+"}${t.keys.toUpperCase()})` : t.name}>
                <button type="button" className="sx-format-btn" aria-label={t.name} onMouseDown={(e) => e.preventDefault()} onClick={() => apply(t.act)}>
                  {t.icon}
                </button>
              </Tooltip>
            ))}
          </div>
        )}
        <textarea ref={area} className="fx-input sx-composer-input" rows={compact ? 2 : open ? 3 : 1} aria-label={label} placeholder={placeholder}
          value={text} maxLength={10_000} autoFocus={autoFocus}
          onChange={(e) => { setText(e.target.value); setCaret(e.target.selectionStart); }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart === e.currentTarget.selectionEnd ? e.currentTarget.selectionStart : 0)}
          onKeyDown={onKeyDown} onPaste={(e) => void onPaste(e)}
          aria-autocomplete="list" aria-controls={candidates.length ? mentionList : undefined}
          aria-activedescendant={candidates.length ? `${mentionList}-${Math.min(activeMention, candidates.length - 1)}` : undefined} />
        {images.length > 0 && (
          <ul className="sx-composer-images" aria-label="Images in this update">
            {images.map((im, i) => (
              <li key={`${im.id}-${i}`} className="sx-composer-image">
                <img src={`/api/files/${im.id}`} alt={im.name} title={im.name} />
                <button type="button" className="sx-picker-chip-x sx-composer-image-x" aria-label={`Take ${im.name || "the image"} out`}
                  onClick={() => setText((t) => t.replace(im.tag, "").replace(/\n{3,}/g, "\n\n"))}><X aria-hidden /></button>
              </li>
            ))}
          </ul>
        )}
        <div className="sx-composer-foot">
          {attachable && (<>
            <Tooltip content="Mention someone">
              <button type="button" className="sx-format-btn sx-composer-tool" aria-label="Mention someone" onMouseDown={(e) => e.preventDefault()} onClick={mention}><AtSign {...ICON_SM} aria-hidden /></button>
            </Tooltip>
            <Tooltip content="Attach files (or drop them here)">
              <button type="button" className="sx-format-btn sx-composer-tool" aria-label="Attach files" onClick={() => picker.current?.click()}><Paperclip {...ICON_SM} aria-hidden /></button>
            </Tooltip>
          </>)}
          {withVisibility && (
            <span className="sx-composer-who" data-who={visibility}>
              <Segmented label="Who can see it" size="sm" value={visibility} onValueChange={(v) => setVisibility(v as "internal" | "client")}
                options={[{ value: "internal", label: "Team only" }, { value: "client", label: "Client can see" }]} />
            </span>
          )}
          {uploading > 0 && <span className="wl-muted" role="status">Attaching…</span>}
          <span className="sx-composer-send">
            {open && <SubmitChordHint className="fx-kbd" />}
            {onCancel && <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onClick={() => { if (draftKey) safeSession.remove(draftKey); onCancel(); }}>Cancel</button>}
            <button type="submit" className="fx-btn fx-btn-primary fx-btn-sm" disabled={busy || uploading > 0 || !text.trim()} aria-keyshortcuts={SUBMIT_CHORD_ARIA}>
              {busy ? "Saving…" : submitLabel}
            </button>
          </span>
        </div>
        {over && <div className="sx-composer-drop" aria-hidden><Paperclip size={20} strokeWidth={1.75} />Drop to attach</div>}
      </div>
      {attachable && <input ref={picker} type="file" multiple hidden tabIndex={-1} onChange={(e) => { const list = [...(e.currentTarget.files ?? [])]; e.currentTarget.value = ""; void attach(list); }} />}
      {!compact && <WritingPresence record={recordId} text={text} />}
      {clientSees && <p className="sx-who-hint"><Globe {...ICON_SM} aria-hidden />The client sees this reply in their portal.</p>}
      {withVisibility && visibility === "client" && <p className="sx-who-hint"><Globe {...ICON_SM} aria-hidden />The client sees this update in their portal.</p>}
      {candidates.length > 0 && (
        <ul id={mentionList} className="wl-mention-list" role="listbox" aria-label="Mention someone">
          {candidates.map((c, i) => (
            <li key={c.id} id={`${mentionList}-${i}`} role="option" aria-selected={i === activeMention}>
              <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" data-active={i === activeMention || undefined} tabIndex={-1}
                onMouseDown={(e) => e.preventDefault()} onMouseEnter={() => setActiveMention(i)} onClick={() => pick(c)}>
                <Face name={c.name} agent={agents.has(c.id)} size="xs" />{c.name}{agents.has(c.id) ? <AgentTag compact /> : c.email ? <span className="wl-muted"> {c.email}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}
