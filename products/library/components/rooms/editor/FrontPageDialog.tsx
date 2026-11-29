"use client";

import { useEffect, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Combobox } from "@/packages/brand/react/Combobox";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { FileDrop } from "@/packages/brand/react/FileDrop";
import { Field } from "@/packages/brand/react/Form";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import { Spinner } from "@/packages/brand/react/Spinner";
import { toast, toastError } from "@/packages/brand/react/toast-store";
import { ArtifactIcon } from "@/components/icons";
import {
  addFrontPageAction,
  findInteractivePagesAction,
  frontFromLayoutAction,
  frontLayoutsAction,
  makeFrontPageAction,
  setFrontPageAction,
  type FrontMadeState,
  type LayoutsState,
} from "@/app/(app)/rooms/[id]/front-actions";
import { removeItemAction } from "@/app/(app)/rooms/actions";
import type { FrontDesignAnswer } from "@/app/api/rooms/[id]/front-design/route";
import { readAskStream } from "@/lib/ask/wire";
import { caught } from "../failed";
import { designWords, savedWhere, type DesignOutlook } from "./design-words";
import e from "./editor.module.css";

/**
 * A custom front page, made from the room (owner, lib/rooms/front-design.ts).
 * One dialog, four ways in, each a plain choice that opens its own short step: a page the company already has, one
 * of its saved layouts, HTML uploaded or pasted, or a first design drafted by AI from what the room holds. Every way
 * ends with a normal interactive page in the room's space, set as the page that opens the room.
 */

type Way = "choose" | "layout" | "html" | "ai";

const WAYS: Array<{ way: Way; icon: IconName; title: string; hint: string }> = [
  { way: "ai", icon: "sparkles", title: "Design it with AI", hint: "" },
  { way: "layout", icon: "layout-template", title: "Start from a saved layout", hint: "The same design you used before, for this client." },
  { way: "choose", icon: "file", title: "Use a page you already have", hint: "An interactive page from this room or a space it may show." },
  { way: "html", icon: "code-xml", title: "Upload or paste HTML", hint: "A page a designer or a tool made for you." },
];

export function FrontPageDialog({
  roomId,
  roomName,
  open,
  onOpenChange,
  inRoom,
  ai,
  outlook,
  previous,
}: {
  /** What the AI way has to work with here: an empty room and a missing brand colour are said before it is pressed. */
  outlook: DesignOutlook;
  /** The custom front page this one replaces, when there is one: it leaves the room, since it was only there to open it. */
  previous: { id: string; title: string } | null;
  roomId: string;
  roomName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The room's own interactive pages that are not its front page. */
  inRoom: Array<{ id: string; title: string }>;
  /** Null when AI can draft here; else why not, in a sentence. */
  ai: string | null;
}) {
  const router = useRouter();
  const [way, setWay] = useState<Way | null>(null);
  const [busy, start] = useTransition();
  const [picked, setPicked] = useState("");
  const [layouts, setLayouts] = useState<LayoutsState | null>(null);
  const [title, setTitle] = useState("");
  const [html, setHtml] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [brief, setBrief] = useState("");
  const words = designWords(outlook);
  useEffect(() => {
    if (!open) return;
    setWay(null);
    setPicked("");
    setHtml("");
    setFileName(null);
    setBrief("");
    setTitle("");
  }, [open]);
  useEffect(() => {
    if (!open || way !== "layout" || layouts?.ok) return;
    let live = true;
    void caught("The layouts could not be read", frontLayoutsAction(roomId)).then((got) => live && got && setLayouts(got));
    return () => {
      live = false;
    };
  }, [open, way, roomId, layouts?.ok]);

  // "Design it with AI" answers as lines (a waiting line every 20 s, then the page made or why not), so a long page
  // is not cut off by the proxy's minute; the room is then read again, as an action's answer would have had it.
  const design = async (): Promise<FrontMadeState | { error?: string }> => {
    const unreachable: FrontDesignAnswer = { type: "refused", error: "The page could not be designed just now. Try again in a minute." };
    const res = await fetch(`/api/rooms/${roomId}/front-design`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ brief }) });
    const answer = res.ok && res.body ? await readAskStream<FrontDesignAnswer>(res.body, () => {}, unreachable) : unreachable;
    if (answer.type !== "made") return { error: answer.error };
    router.refresh();
    return { ok: true, pageId: answer.pageId, dropped: answer.dropped, waiting: answer.waiting };
  };

  const use = (run: () => Promise<FrontMadeState | { error?: string }>, said: string) =>
    start(async () => {
      const done = await caught("The front page did not change", run());
      if (!done) return;
      if (done.error) return void toastError("The front page did not change", new Error(done.error));
      onOpenChange(false);
      // On a published room a page made here only waits (the room's draft front page): nothing in the room changes, and the page before it stays where people see it.
      if ("waiting" in done && done.waiting) {
        const left = "dropped" in done && done.dropped ? ` ${done.dropped === 1 ? "One thing it names on another site was" : `${done.dropped} things it names on other sites were`} left out: a room's pages load nothing from elsewhere.` : "";
        return void toast(`Saved as a draft front page. People keep the front page they have until you use this one.${left}`, { tone: "success" });
      }
      // A page made here replaces the one before it, which was in the room only to open it: that one goes out (it stays in the library). Choosing among pages already in the room moves the mark and takes nothing out.
      const gone = previous && "pageId" in done && done.pageId ? await caught("The page before it stayed in the room", removeItemAction(roomId, previous.id)) : null;
      const before = gone && !gone.error ? ` ${previous!.title} is out of the room; it is still in your library.` : "";
      const dropped = "dropped" in done && done.dropped ? ` ${done.dropped === 1 ? "One thing it names on another site was" : `${done.dropped} things it names on other sites were`} left out: a room's pages load nothing from elsewhere.` : "";
      toast(`${said}${before}${dropped}`, { tone: "success" });
    });

  const back = (
    <button type="button" className="fx-btn fx-btn-ghost" disabled={busy} onClick={() => setWay(null)}>
      <Icon name="chevron-left" />
      <span>Back</span>
    </button>
  );
  const foot = (action: ReactNode) => (
    <DialogFooter>
      {back}
      {action}
    </DialogFooter>
  );

  let body: ReactNode;
  if (way === null) {
    body = (
      <>
        <DialogDescription>A page with its own design that is the whole room: it places the room's documents and its question box itself. It greets each person by name and wears your brand.</DialogDescription>
        <ul className={e.wayList}>
          {WAYS.map((w) => (
            <li key={w.way}>
              <button type="button" className={e.wayRow} data-way={w.way} onClick={() => setWay(w.way)}>
                <span className={e.wayIcon} aria-hidden="true">
                  <Icon name={w.icon} />
                </span>
                <span className={e.wayText}>
                  <strong>{w.title}</strong>
                  <span>{w.way === "ai" ? words.hint : w.hint}</span>
                </span>
                <Icon name="chevron-right" />
              </button>
            </li>
          ))}
        </ul>
        <DialogFooter>
          <DialogClose className="fx-btn">Cancel</DialogClose>
        </DialogFooter>
      </>
    );
  } else if (way === "choose") {
    body = (
      <>
        <DialogDescription>Choose the interactive page that opens {roomName}.</DialogDescription>
        {inRoom.length > 0 && (
          <ul className={e.pickList} aria-label="Interactive pages in this room">
            {inRoom.map((p) => (
              <li key={p.id}>
                <button type="button" className={e.pickRow} disabled={busy} onClick={() => use(() => setFrontPageAction(roomId, p.id), `${p.title} opens the room now.`)}>
                  <ArtifactIcon size={18} />
                  <span>{p.title}</span>
                  <span className="fx-hint">In this room</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <Field label={inRoom.length ? "Or find another interactive page" : "Find an interactive page"}>
          <Combobox
            value={picked}
            onValueChange={setPicked}
            options={[]}
            loadOptions={async (q) => {
              const found = await caught("Could not search the pages", findInteractivePagesAction(roomId, q));
              return found?.ok ? found.pages.map((p) => ({ value: p.id, label: p.title, detail: p.space })) : [];
            }}
            placeholder="Search by title"
            emptyText="No interactive page by that name that this room may show."
          />
        </Field>
        {foot(
          <button type="button" className="fx-btn fx-btn-primary" disabled={busy || !picked} onClick={() => use(() => addFrontPageAction(roomId, picked), "That page opens the room now.")}>
            Use this page
          </button>,
        )}
      </>
    );
  } else if (way === "layout") {
    const list = layouts?.ok ? layouts.layouts : null;
    body = (
      <>
        <DialogDescription>A copy is made for this room, so changing it here never changes the layout. Names and the company are filled in for each reader.</DialogDescription>
        {!layouts ? (
          <Spinner label="Reading your layouts" />
        ) : !list?.length ? (
          <p className={e.wayEmpty}>
            No saved layouts yet. Open an interactive page you like, choose <strong>Make a template for this space</strong> in its menu, and it is offered here for every room.
          </p>
        ) : (
          <ul className={e.pickList} aria-label="Saved layouts">
            {list.map((l) => (
              <li key={l.id}>
                <button type="button" className={e.pickRow} disabled={busy} onClick={() => use(() => frontFromLayoutAction(roomId, l.id), `A copy of ${l.title} opens the room now.`)}>
                  <Icon name="layout-template" />
                  <span>{l.title}</span>
                  <span className="fx-hint">{l.scope === "organisation" ? "For everyone" : l.space}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {foot(null)}
      </>
    );
  } else if (way === "html") {
    body = (
      <>
        <DialogDescription>One HTML page, with its styles and scripts inside it. It is saved as an interactive page {savedWhere(outlook.space)}, where you can change it later.</DialogDescription>
        <FileDrop
          accept=".html,.htm,text/html"
          maxSize={4 * 1024 * 1024}
          label={fileName ? `${fileName} is ready` : "Drop an .html file here"}
          chooseLabel={fileName ? "Choose another file" : "Choose a file"}
          disabled={busy}
          onFiles={(files) => {
            const file = files[0];
            if (!file) return;
            void file.text().then((text) => {
              setHtml(text);
              setFileName(file.name);
              if (!title.trim()) setTitle(file.name.replace(/\.html?$/i, ""));
            });
          }}
          onReject={() => toastError("That file cannot be used", new Error("Choose one .html file of at most 4 MB."))}
        />
        <Field label="Or paste the HTML">
          <Textarea
            value={html}
            onChange={(event) => {
              setHtml(event.currentTarget.value);
              setFileName(null);
            }}
            rows={5}
            spellCheck={false}
            placeholder="<!doctype html>…"
            className={e.wayCode}
          />
        </Field>
        <Field label="Name" hint="What the page is called in your library. Visitors do not see it.">
          <Input value={title} onValueChange={setTitle} maxLength={200} autoComplete="off" placeholder={`${roomName}: front page`} />
        </Field>
        {foot(
          <button type="button" className="fx-btn fx-btn-primary" disabled={busy || !html.trim()} onClick={() => use(() => makeFrontPageAction(roomId, { title, html }), "Saved, and it opens the room now.")}>
            {busy ? "Saving…" : "Use this page"}
          </button>,
        )}
      </>
    );
  } else {
    body = (
      <>
        <DialogDescription>{words.lead}</DialogDescription>
        {!ai && words.empty && (
          <Alert tone="info" data-design-note="empty">
            {words.empty}
          </Alert>
        )}
        {!ai && words.plain && <p className="fx-hint" data-design-note="plain">{words.plain}</p>}
        {ai ? (
          <p className={e.wayEmpty}>{ai}</p>
        ) : (
          <Field label="Anything it should know?" hint="Optional. Such as the tone, what matters most to this client, or what to lead with.">
            <Textarea value={brief} onChange={(event) => setBrief(event.currentTarget.value)} rows={3} maxLength={1000} disabled={busy} data-autofocus="" placeholder="Lead with the pilot's three outcomes. Calm and confident." />
          </Field>
        )}
        {busy && (
          <p className={e.wayBusy} role="status">
            <Spinner label="Designing the page" />
            <span>Designing the page. This usually takes under a minute, and a long page up to two. Keep this window open.</span>
          </p>
        )}
        {foot(
          <button type="button" className="fx-btn fx-btn-primary" disabled={busy || !!ai} onClick={() => use(design, "Drafted by AI, and it opens the room now. Read it through before you send the room.")}>
            <Icon name="sparkles" />
            <span>{busy ? "Designing…" : "Design the page"}</span>
          </button>,
        )}
      </>
    );
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}>
      <DialogContent size="md" closeLabel="Close" dismissible={!busy}>
        <DialogTitle>{way === null ? "A custom front page" : WAYS.find((w) => w.way === way)!.title}</DialogTitle>
        {body}
      </DialogContent>
    </Dialog>
  );
}
