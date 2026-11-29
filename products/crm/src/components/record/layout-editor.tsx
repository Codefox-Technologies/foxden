"use client";

import { createContext, useContext, useEffect, useState, useTransition, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, GripVertical } from "lucide-react";
import { IconButton } from "@brand/react/controls";
import { Switch } from "@brand/react/Choice";
import { toast } from "@brand/react/toast-store";
import { buttonClass } from "@brand/react/controls";
import { EditBar, type EditScope } from "@/components/edit-mode";
import { Badge, cx } from "@/components/ui";
import { useSortable } from "@/components/sortable";
import { saveRecordPageLayoutAction } from "@/app/(crm)/record-layout-actions";
import { RECORD_CARDS, TAB_NAME_MAX, cardWords, type CardModule, type RecordColumn, type RecordLayout, type RecordObject } from "@/modules/settings/record-cards";

type Layout = Omit<RecordLayout, "object">;
type Card = { key: string; column: RecordColumn; name: string; locked: boolean };

const Editing = createContext<{ object: RecordObject; layout: Layout; set: (next: Layout) => void; cards: Card[] } | null>(null);

/**
 * A record page in edit mode, in place (Corwin, from the
 * "Edit layout" on every record page, as Twenty edits a record page where it
 * stands): each card of the page as it is now, with a grip to move it within
 * its column, a switch, and for a side-column card the tab it sits in.
 * Nothing is saved until Done; Cancel leaves it as it was. Done saves it for
 * the person (`users.record_layout`), or, when an admin picks Everyone in the
 * bar, for the team (`record_layout`), through the same service as
 * `set_record_layout`.
 */
export function LayoutEditing({
  editing,
  object,
  layout,
  admin = false,
  own = false,
  modules,
  children,
}: {
  editing: boolean;
  object: RecordObject;
  layout: Layout;
  /** An admin also saves it for everyone. */
  admin?: boolean;
  /** The person reads their own layout now, so "Back to the team's layout" is offered. */
  own?: boolean;
  /** The instance's modules, for a card named by one (the deal's Agreements); all of them when not given. */
  modules?: readonly string[];
  children: ReactNode;
}) {
  const [draft, setDraft] = useState(layout);
  // An admin's page opens on the team's, as before; anyone else's on their own.
  const [scope, setScope] = useState<EditScope>(admin && !own ? "everyone" : "me");
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const pathname = usePathname();
  // Each Customise starts from what is saved: a Cancel's changes, or a refusal, are not carried into the next.
  const [was, setWas] = useState(editing);
  if (was !== editing) {
    setWas(editing);
    setDraft(layout);
    setError(null);
  }
  // Below xl the bar sits under the header and the strip, off a phone's or a
  // tablet's first screen: Edit layout there brings it into view, where it sticks.
  useEffect(() => {
    if (!editing) return;
    const bar = document.querySelector<HTMLElement>("[data-edit-bar]");
    if (!bar || bar.getBoundingClientRect().bottom <= window.innerHeight) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollBy({ top: bar.getBoundingClientRect().top - (parseFloat(getComputedStyle(bar).top) || 0), behavior: reduce ? "auto" : "smooth" });
  }, [editing]);
  if (!editing) return children;
  const isOn = (m: CardModule) => !modules || modules.includes(m);
  const cards: Card[] = RECORD_CARDS[object].map((c) => ({ key: c.key, column: c.column, name: cardWords(c, isOn).name, locked: "locked" in c }));
  const save = (layout: Layout | null, saved: string, as: "me" | "team") =>
    start(async () => {
      const result = await saveRecordPageLayoutAction(object, layout, as).catch(() => ({ error: "Could not reach Fennec. Your changes are still here: press Done to try again." }));
      if (result.error) return setError(result.error);
      toast(saved, { tone: "success" });
      router.push(pathname);
    });
  // "Saved", as the Overview's Done says; the bar said whose it is.
  const done = () => save(draft, "Saved", scope === "everyone" ? "team" : "me");
  return (
    <Editing.Provider value={{ object, layout: draft, set: setDraft, cards }}>
      {/* The same bar as the Overview's and the dashboards' edit mode (Corwin). */}
      <EditBar
        what="this page's layout"
        scope={admin ? { value: scope, onChange: setScope, hint: scope === "everyone" ? "Everyone without a layout of their own sees it." : "Only you see it." } : null}
        onCancel={() => router.push(pathname)}
        onDone={done}
        pending={pending}
        status={error ? { error } : undefined}
      >
        {own ? (
          <button type="button" className={buttonClass({ variant: "ghost", size: "sm" })} disabled={pending} onClick={() => save(null, "Back to the team's layout", "me")}>
            Back to the team&apos;s layout
          </button>
        ) : null}
      </EditBar>
      {children}
    </Editing.Provider>
  );
}

/** One column of the page in edit mode: every card it can hold, the page's own drawing of it under its controls. */
export function EditColumn({ column, cards }: { column: RecordColumn; cards: { key: string; node: ReactNode }[] }) {
  const ctx = useContext(Editing)!;
  const rows = ctx.layout.order
    .map((key) => ctx.cards.find((c) => c.key === key && c.column === column))
    .filter((c): c is Card => !!c);
  const sortable = useSortable({
    items: rows,
    keyOf: (c) => c.key,
    labelOf: (c) => c.name,
    // This column's cards in their new order, where this column's cards were.
    onChange: (next) => {
      const mine = new Set(next.map((c) => c.key));
      const queue = next.map((c) => c.key);
      ctx.set({ ...ctx.layout, order: ctx.layout.order.map((key) => (mine.has(key) ? queue.shift()! : key)) });
    },
  });
  const toggle = (key: string, on: boolean) =>
    ctx.set({ ...ctx.layout, off: on ? ctx.layout.off.filter((k) => k !== key) : [...ctx.layout.off, key] });
  const setTab = (key: string, typed: string) => {
    const tabs = { ...ctx.layout.tabs };
    const tab = typed.trim().replace(/\s+/g, " ");
    if (tab) tabs[key] = tab;
    else delete tabs[key];
    ctx.set({ ...ctx.layout, tabs });
  };
  return (
    <>
      {sortable.items.map((card) => {
        const on = !ctx.layout.off.includes(card.key);
        const node = cards.find((c) => c.key === card.key)?.node;
        // The moves the grip also makes, for a keyboard or a steadier hand (WCAG 2.5.7).
        const moves = (
          <span className="ml-auto flex items-center gap-1">
            <IconButton type="button" aria-label={`Move ${card.name} up`} disabled={!sortable.canNudge(card.key, -1)} onClick={() => sortable.nudge(card.key, -1)}>
              <ArrowUp aria-hidden className="size-3.5" />
            </IconButton>
            <IconButton type="button" aria-label={`Move ${card.name} down`} disabled={!sortable.canNudge(card.key, 1)} onClick={() => sortable.nudge(card.key, 1)}>
              <ArrowDown aria-hidden className="size-3.5" />
            </IconButton>
          </span>
        );
        return (
          <div key={card.key} {...sortable.item(card.key)} className="rounded-xl border-2 border-dashed border-accent-300 bg-[var(--fx-surface)] data-dragging:border-accent-500" data-edit-card={card.key}>
            <div className={cx("flex items-center gap-2 px-3 pt-2", column === "work" && "pb-2")}>
              <IconButton type="button" aria-label={`Drag ${card.name}`} className="shrink-0 cursor-grab touch-none text-muted-foreground" {...sortable.grip(card.key)}>
                <GripVertical aria-hidden className="size-4" />
              </IconButton>
              <span className={cx("min-w-0 flex-1 truncate text-sm font-semibold", !on && "text-muted-foreground")}>{card.name}</span>
              {column === "work" ? moves : null}
              <Switch checked={on} aria-label={`Show ${card.name}`} disabled={card.locked} onCheckedChange={(next) => toggle(card.key, next)} />
            </div>
            {/* The second line, for a side card: the tab it sits in. */}
            <div className={cx("flex flex-wrap items-center gap-2 px-3 pt-1 pb-2 pl-12 max-sm:pl-3", column === "work" && "hidden")}>
              {card.locked ? <Badge tone="neutral">Always on</Badge> : null}
              {column === "facts" ? (
                <input
                  defaultValue={ctx.layout.tabs[card.key] ?? ""}
                  maxLength={TAB_NAME_MAX}
                  placeholder="No tab"
                  aria-label={`Tab for ${card.name}`}
                  onBlur={(event) => setTab(card.key, event.currentTarget.value)}
                  className="fx-input fx-input-sm w-28"
                />
              ) : null}
              {column === "facts" ? moves : null}
            </div>
            {/* The card as this record draws it, whole (Corwin: a cut-off Fields card), under a veil: in edit mode it is a thing to place, not to use. */}
            <div className={cx("pointer-events-none px-1 pb-1 select-none", !on && "opacity-40")} aria-hidden inert>
              {node ?? <p className="px-3 pb-3 text-xs text-muted-foreground">Not on this record: it shows on records that have it.</p>}
            </div>
          </div>
        );
      })}
      {sortable.announcer}
    </>
  );
}
