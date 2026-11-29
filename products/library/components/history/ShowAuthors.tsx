"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from "react";
import type { Editor } from "@tiptap/react";
import { Avatar, AvatarStack, Person } from "@/packages/brand/react/Avatar";
import { HoverCard } from "@/packages/brand/react/HoverCard";
import { MachineIcon, MachineLine } from "@/packages/brand/react/MachineLine";
import type { PersonHue } from "@/packages/brand/react/person-hues";
import { Spinner } from "@/packages/brand/react/Spinner";
import { ToggleGroup } from "@/packages/brand/react/Toggle";
import { Button } from "@/packages/brand/react/controls";
import { exactTime, LocalTime, useReaderZone } from "@/components/LocalTime";
import type { AuthoredVersion, PageAuthors } from "@/lib/history/authors";
import { blocksAt, buildKey, cardWho, cardWhoText, facesOf, huesOf, keyLabel, matchBlocks, paintCss, paintOf, versionHref, type KeyEntry, type Paint } from "./ShowAuthors.logic";
import { useShowAuthors } from "./show-authors-state";
import styles from "./ShowAuthors.module.css";

/**
 * Show authors, over a live doc (the byline's "Show authors" turns it on, ShowAuthorsToggle.tsx): a key of who wrote the page as
 * it reads now, each person by their face ("Written by Mo (12 parts), Corwin (3)"), and a thin mark beside each block in
 * the colour of the person who wrote it, whose card shows their face, when, in which version, and leads to that
 * version. Every person on the page has one colour (`huesOf`, den canon 7.9), worn by their face's ring and by every
 * mark of theirs; a part an AI wrote for them is the same colour, dashed. Pressing a name in the key picks out that
 * author's blocks in their colour.
 *
 * The attribution is the server's (GET /api/pages/<id>/authors, lib/history/authors.ts), for the latest saved
 * version. The marks find their blocks in the live editor (Tiptap keeps itself on its root element as `editor`):
 * its doc's leaf blocks in `blocksIn`'s order, matched to the attributed ones by their text, so a block typed since
 * the version was saved is left unmarked and the key says the page has moved on. Nothing is written to the doc: the
 * marks are an overlay beside it, measured from the editor's own DOM and measured again as it changes.
 */
export function ShowAuthors({ pageId, current }: { pageId: string; /** The page's latest version as the server drew it. */ current: number | null }) {
  const on = useShowAuthors(pageId);
  return on ? <Shown pageId={pageId} current={current} /> : null;
}

type Loaded = { status: "loading" } | { status: "failed" } | { status: "done"; authors: PageAuthors };

const UNAVAILABLE: Record<Extract<PageAuthors, { kind: "unavailable" }>["reason"], string> = {
  "not-a-doc": "Show authors is for text pages.",
  "too-large": "This page is too long to show authors.",
  "no-versions": "Nothing on this page is saved yet, so there are no authors to show.",
};

function Shown({ pageId, current }: { pageId: string; current: number | null }) {
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let gone = false;
    setLoaded({ status: "loading" });
    fetch(`/api/pages/${encodeURIComponent(pageId)}/authors`, { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error(`authors: ${res.status}`);
        return (await res.json()) as PageAuthors;
      })
      .then(
        (authors) => !gone && setLoaded({ status: "done", authors }),
        () => !gone && setLoaded({ status: "failed" }),
      );
    return () => {
      gone = true;
    };
  }, [pageId, attempt, current]);

  if (loaded.status === "loading") {
    return (
      <div className={styles.key}>
        <Spinner size="sm" label="Finding who wrote each part" />
        <span aria-hidden="true">Finding who wrote each part</span>
      </div>
    );
  }
  if (loaded.status === "failed") {
    return (
      <div className={styles.key} role="status">
        <span>Who wrote each part could not be found just now.</span>
        <Button variant="ghost" size="sm" onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
      </div>
    );
  }
  const { authors } = loaded;
  if (authors.kind === "unavailable") {
    return (
      <p className={styles.key} role="status">
        {UNAVAILABLE[authors.reason]}
      </p>
    );
  }
  return <Attributed pageId={pageId} current={current} authors={authors} />;
}

type Ok = Extract<PageAuthors, { kind: "ok" }>;

function Attributed({ pageId, current, authors }: { pageId: string; current: number | null; authors: Ok }) {
  const root = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState("");
  const key = useMemo(() => buildKey(authors.blocks, authors.versions), [authors]);
  const hues = useMemo(() => huesOf(key), [key]);
  const versionOf = useMemo(() => new Map(authors.versions.map((v) => [v.number, v])), [authors]);
  const editor = useLiveEditor(root);
  const layout = useLayout(editor, root, layer, authors);
  const behind = (current !== null && authors.version < current) || layout?.stale === true;
  const chosen = key.find((k) => k.id === picked);
  const lit = chosen?.versions ?? null;
  const litHue = chosen?.face ? hues.get(chosen.face.id) : undefined;

  if (!key.length) {
    return (
      <p className={styles.key} role="status">
        Nothing is written on this page yet.
      </p>
    );
  }
  return (
    <div ref={root} className={styles.shown}>
      <div className={styles.key}>
        <span aria-hidden="true">Written by</span>
        <ToggleGroup
          type="single"
          size="sm"
          label="Written by"
          items={key.map((k, i) => ({ value: k.id, label: keyLabel(k, i === 0, authors.from), icon: <KeyFace entry={k} hue={k.face ? hues.get(k.face.id) : undefined} /> }))}
          value={picked}
          onValueChange={setPicked}
        />
      </div>
      {behind && (
        <p className="lib-note" role="status">
          Changes since the last saved version are not shown yet.
        </p>
      )}
      <div ref={layer} className={styles.layer}>
        {layout && (
          <Marks
            pageId={pageId}
            from={authors.from}
            placed={layout.placed.map((p) => {
              const version = authors.blocks[p.block]?.version ?? null;
              return { ...p, version, paint: paintOf(version === null ? undefined : versionOf.get(version), hues), lit: lit === null ? null : lit.has(version) };
            })}
            versionOf={versionOf}
            hues={hues}
            litHue={litHue}
          />
        )}
      </div>
    </div>
  );
}

/** A person's colour as the ring round their face, so it shows over a photo too. */
const ring = (hue: PersonHue | undefined) => (hue ? ({ "--ring": `var(--fx-person-${hue}-mark)` } as CSSProperties) : undefined);

/** A name's face in the key: the person, or for an AI's write the machine's head in the colour of the person it wrote for. */
function KeyFace({ entry, hue }: { entry: KeyEntry; hue: PersonHue | undefined }) {
  if (!entry.face) return null;
  return entry.ai ? (
    <Avatar name={entry.ai} mark={<MachineIcon />} hue={hue} size="xs" className={styles.ringed} style={ring(hue)} />
  ) : (
    <Avatar name={entry.face.name} image={entry.face.image} hue={hue} size="xs" className={styles.ringed} style={ring(hue)} />
  );
}

/** A block of the page found on screen, where it is drawn relative to the marks' layer. */
interface Placed {
  /** Its index in the attributed blocks. */
  block: number;
  top: number;
  height: number;
  /** Where its mark stands: the margin, or inside a table's cell, the cell's own edge. */
  x: number;
  /** The block's own left edge and width, for its highlight. */
  left: number;
  width: number;
}

/** How far the mark's box stands left of what it marks: the editor's own gutter (its block handles), or a cell's text. */
const MARK_OFFSET = 16;

/** The editor's left edge, its gutter included: the block handles stand in the padding of an element around its text. */
function editorLeft(dom: HTMLElement): number {
  let left = dom.getBoundingClientRect().left;
  for (let el = dom.parentElement, n = 0; el && n < 2; el = el.parentElement, n++) left = Math.min(left, el.getBoundingClientRect().left);
  return left;
}

/** One measure as text, so a measure that moved nothing draws nothing again (one runs on every keystroke). */
const signature = (layout: { placed: Placed[]; stale: boolean }) => `${layout.stale}|${layout.placed.map((p) => `${p.block}:${Math.round(p.top)}:${Math.round(p.height)}:${Math.round(p.x)}:${Math.round(p.left)}:${Math.round(p.width)}`).join(",")}`;

/** The live editor below this component in the page's section, as Tiptap leaves it on its root element; null until it is there. */
function useLiveEditor(root: RefObject<HTMLElement | null>): Editor | null {
  const [editor, setEditor] = useState<Editor | null>(null);
  useEffect(() => {
    // The editor comes and goes (it arrives after the saved text, is drawn again read only, or swapped for a draft in
    // suggest mode), so it is looked for again twice a second, which costs one query.
    const find = () => {
      const dom = root.current?.parentElement?.querySelector<HTMLElement & { editor?: Editor }>(".ProseMirror");
      const found = dom?.editor && !dom.editor.isDestroyed ? dom.editor : null;
      setEditor((was) => (was === found ? was : found));
    };
    find();
    const timer = setInterval(find, 500);
    return () => clearInterval(timer);
  }, [root]);
  return editor;
}

/** Where each attributed block is drawn in the live editor, measured again as the doc, the page or the window changes. */
function useLayout(editor: Editor | null, root: RefObject<HTMLElement | null>, layer: RefObject<HTMLElement | null>, authors: Ok): { placed: Placed[]; stale: boolean } | null {
  const [layout, setLayout] = useState<{ placed: Placed[]; stale: boolean } | null>(null);
  const texts = useMemo(() => authors.blocks.map((b) => b.text), [authors]);
  useEffect(() => {
    const box = layer.current;
    if (!editor || !box) {
      setLayout(null);
      return;
    }
    let frame = 0;
    const measure = () => {
      frame = 0;
      if (editor.isDestroyed) return;
      const live = blocksAt(editor.state.doc);
      const { at, stale } = matchBlocks(texts, live.map((b) => b.node.textContent));
      const origin = box.getBoundingClientRect();
      // The margin's marks stand left of the editor and its block handles, and never past the screen's left edge, so
      // nothing scrolls sideways and no handle is covered.
      const margin = Math.max(editorLeft(editor.view.dom) - origin.left - MARK_OFFSET, -origin.left);
      const placed: Placed[] = [];
      live.forEach(({ pos }, i) => {
        const block = at[i];
        if (block === null || block === undefined) return;
        const dom = editor.view.nodeDOM(pos);
        if (!(dom instanceof HTMLElement)) return;
        const r = dom.getBoundingClientRect();
        // Hidden (a first heading that says the title again, the Markdown view, the saved text standing in): no mark.
        if (!r.height) return;
        const left = r.left - origin.left;
        placed.push({ block, top: r.top - origin.top, height: r.height, x: dom.closest("td, th") ? Math.max(left - MARK_OFFSET + 4, margin) : margin, left, width: r.width });
      });
      const next = { placed, stale };
      setLayout((was) => (was && signature(was) === signature(next) ? was : next));
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    schedule();
    editor.on("transaction", schedule);
    const resize = new ResizeObserver(schedule);
    resize.observe(editor.view.dom);
    if (root.current) resize.observe(root.current);
    if (root.current?.parentElement) resize.observe(root.current.parentElement);
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      editor.off("transaction", schedule);
      resize.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [editor, root, layer, texts]);
  return layout;
}

type Drawn = Placed & {
  version: number | null;
  /** Its writers' colours, and whether an AI wrote it for them. */
  paint: Paint;
  /** Picked out by the key (true), left out by it (false), or nothing picked (null). */
  lit: boolean | null;
};

/** The marks: one tab stop, the arrows between them (Home and End to the first and last). */
function Marks({ pageId, from, placed, versionOf, hues, litHue }: { pageId: string; from: number; placed: Drawn[]; versionOf: Map<number, AuthoredVersion>; hues: Map<string, PersonHue>; /** The picked person's colour, for their blocks' ground. */ litHue: PersonHue | undefined }) {
  const [focused, setFocused] = useState(0);
  const tab = Math.min(focused, placed.length - 1);
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const marks = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-mark]")];
    const at = marks.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    const next = event.key === "ArrowDown" ? at + 1 : event.key === "ArrowUp" ? at - 1 : event.key === "Home" ? 0 : event.key === "End" ? marks.length - 1 : null;
    if (next === null || next < 0 || next >= marks.length) return;
    event.preventDefault();
    marks[next]!.focus();
  };
  return (
    <div role="group" aria-label="Who wrote each part" onKeyDown={move}>
      {placed.map((p) =>
        p.lit ? <div key={`band-${p.block}`} className={styles.band} style={{ top: p.top, height: p.height, left: p.left - 4, width: p.width + 8, ...(litHue ? { "--soft": `var(--fx-person-${litHue}-soft)` } : {}) } as CSSProperties} aria-hidden="true" /> : null,
      )}
      {placed.map((p, i) => {
        const v = p.version === null ? undefined : versionOf.get(p.version);
        return <Mark key={p.block} pageId={pageId} from={from} place={p} version={v} hues={hues} tabIndex={i === tab ? 0 : -1} onFocus={() => setFocused(i)} />;
      })}
    </div>
  );
}

/**
 * One block's mark, and its card: open while the pointer rests on it or the focus is on it (HoverCard), and kept open
 * by a press or a tap, which a phone needs, until the next press, a tap elsewhere or Escape.
 */
function Mark({ pageId, from, place, version, hues, tabIndex, onFocus }: { pageId: string; from: number; place: Drawn; version: AuthoredVersion | undefined; hues: Map<string, PersonHue>; tabIndex: number; onFocus: () => void }) {
  const [open, setOpen] = useState(false);
  const pinned = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  // Heard before HoverCard's own outside press and Escape (the window's capture comes first), so they close it.
  useEffect(() => {
    if (!open) return;
    const press = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!trigger.current?.contains(target) && !card.current?.contains(target)) pinned.current = false;
    };
    const key = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") pinned.current = false;
    };
    window.addEventListener("pointerdown", press, true);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("pointerdown", press, true);
      window.removeEventListener("keydown", key, true);
    };
  }, [open]);
  const name = version ? `${cardWhoText(version)}, version ${version.number}` : `Written before version ${from}`;
  return (
    <HoverCard
      ref={card}
      aria-label={name}
      side="right"
      open={open}
      onOpenChange={(next) => {
        if (next || !pinned.current) setOpen(next);
      }}
      trigger={
        <button
          ref={trigger}
          type="button"
          className={styles.mark}
          data-mark=""
          data-lit={place.lit === true || undefined}
          data-unlit={place.lit === false || undefined}
          data-ai={place.paint.ai || undefined}
          style={{ top: place.top, height: place.height, left: place.x, "--paint": paintCss(place.paint.hues) } as CSSProperties}
          aria-label={name}
          tabIndex={tabIndex}
          onFocus={onFocus}
          onClick={() => {
            pinned.current = !(open && pinned.current);
            setOpen(pinned.current);
          }}
        />
      }
      content={<Card pageId={pageId} from={from} version={version} hues={hues} />}
    />
  );
}

/**
 * A block's card: who wrote it as faces first (one person's face and name, or the faces of a part written together),
 * then, for a machine's write, the machine's line, and the way to the version.
 */
function Card({ pageId, from, version, hues }: { pageId: string; from: number; version: AuthoredVersion | undefined; hues: Map<string, PersonHue> }) {
  const zone = useReaderZone();
  if (!version) {
    return (
      <div className={`fx-card-body ${styles.card}`} data-size="sm">
        <p>Written before version {from}</p>
      </div>
    );
  }
  const who = cardWho(version);
  const faces = facesOf(version);
  const names = who.machine ? faces.map((f) => f.name).join(" and ") : who.text;
  const detail = who.machine ? `Version ${version.number}` : (
    <>
      <LocalTime at={version.createdAt} /> · version {version.number}
    </>
  );
  const [one] = faces;
  return (
    <div className={`fx-card-body ${styles.card}`} data-size="sm">
      {faces.length > 1 ? (
        <span className="fx-person">
          <AvatarStack people={faces.map((f) => ({ name: f.name, image: f.image, hue: hues.get(f.id) }))} />
          <span className="fx-person-text">
            <span className="fx-person-name">{names}</span>
            <span className="fx-person-detail">{detail}</span>
          </span>
        </span>
      ) : one ? (
        <Person name={one.name} image={one.image} hue={hues.get(one.id)} detail={detail} className={styles.ringed} style={ring(hues.get(one.id))}>
          {names}
        </Person>
      ) : (
        <p>
          {names || "Someone"} · {detail}
        </p>
      )}
      {who.machine && <MachineLine compact by={who.machine} when={exactTime(version.createdAt, zone)} dateTime={version.createdAt} />}
      <p>
        <OpenVersion href={versionHref(pageId, version.number)} />
      </p>
    </div>
  );
}

type Transitioning = Document & { startViewTransition?: (update: () => Promise<void>) => unknown };

/**
 * "Open this version": History's comparison, reached with the browser's own cross-fade (a view transition) where it
 * has one and the reader has not asked for less motion; a plain link everywhere else, and for a click that opens a
 * new tab. The fade holds the old page until the address has moved (at most a second and a half), so it never
 * fades into a blank screen.
 */
function OpenVersion({ href }: { href: string }) {
  const router = useRouter();
  return (
    <Link
      href={href}
      onClick={(event) => {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        const doc = document as Transitioning;
        if (!doc.startViewTransition || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
        event.preventDefault();
        const to = new URL(href, window.location.href).pathname;
        doc.startViewTransition(() => {
          router.push(href);
          return new Promise<void>((resolve) => {
            const began = performance.now();
            const wait = () => (window.location.pathname === to || performance.now() - began > 1500 ? requestAnimationFrame(() => resolve()) : requestAnimationFrame(wait));
            wait();
          });
        });
      }}
    >
      Open this version
    </Link>
  );
}
