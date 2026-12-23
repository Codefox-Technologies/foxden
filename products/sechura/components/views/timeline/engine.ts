import { DEP_TYPES } from "@/lib/core/schedule/model";
import type * as Dhtmlx from "dhtmlx-gantt";
import "dhtmlx-gantt/codebase/dhtmlxgantt.css";
import type { GanttLink, GanttTask, TimelineEngine, TimelineRange, TimelineZoom } from "./engine-types";

/** One column per day, week or month; the upper band names the month or year. */
const SCALES: Record<TimelineZoom, { scales: unknown[]; min_column_width: number }> = {
  day: { scales: [{ unit: "month", step: 1, format: "%F %Y" }, { unit: "day", step: 1, format: "%j" }], min_column_width: 34 },
  week: { scales: [{ unit: "month", step: 1, format: "%F %Y" }, { unit: "week", step: 1, format: "%j %M" }], min_column_width: 64 },
  month: { scales: [{ unit: "year", step: 1, format: "%Y" }, { unit: "month", step: 1, format: "%M" }], min_column_width: 72 },
};
const DAY = 86_400_000;

/**
 * dhtmlx-gantt 10 Community (MIT; 8.x/9.x were GPL-2.0, see docs/licences.md),
 * one instance per mount. Record titles are user input: every template
 * escapes them, whatever the engine's own HTML policy. Edits never apply in
 * the engine itself: each is handed to the view, which writes through the
 * commands and re-sets the chart from the answer.
 */
const linkId = (l: GanttLink) => `${l.source}>${l.target}`;
/** Internal to the engine, so DHTMLX_VERSION pins it. */
type KeyDispatcher = { delay(run: () => void, ms?: number): void; clearDelay(): void; _timeout: unknown; isEnabled(): boolean; enable(): void };
const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/**
 * The caller loads the dhtmlx-gantt module natively from app/vendor (./load-engine.ts), so its ~800 KB compile
 * off the main thread.
 */
export const timelineEngineWith = ({ escapeHTML, Gantt }: Pick<typeof Dhtmlx, "escapeHTML" | "Gantt">): TimelineEngine => ({
  mount(el, o) {
    const g = Gantt.getGanttInstance();
    const narrow = el.clientWidth > 0 && el.clientWidth < 640;
    let zoom: TimelineZoom = o.zoom;
    let range: TimelineRange | null = o.range ?? null;
    // The whole range from the first page, padded as the engine pads the bars it fits, so the axis doesn't move as
    // pages arrive.
    const applyRange = () => {
      const c = g.config as unknown as { start_date?: Date; end_date?: Date };
      if (!range) { delete c.start_date; delete c.end_date; return; }
      const unit = zoom, dates = g.date as unknown as Record<string, (d: Date) => Date>;
      c.start_date = g.date.add(dates[`${unit}_start`]!(new Date(range.start)), -1, unit);
      c.end_date = g.date.add(dates[`${unit}_start`]!(new Date(range.end)), 2, unit);
    };
    g.plugins({ keyboard_navigation: true });
    g.i18n.setLocale("en");
    Object.assign(g.config, {
      readonly: o.readOnly,
      drag_links: o.linksEditable,
      drag_progress: false,
      show_progress: false,
      details_on_dblclick: false,
      details_on_create: false,
      open_tree_initially: true,
      date_grid: "%j %M",
      row_height: 36,
      bar_height: 22,
      // On a phone the three columns fill the screen and hide every bar.
      grid_width: narrow ? 150 : 380,
      scale_height: 52,
      link_line_width: 1.5,
      link_arrow_size: 5,
      drag_project: false,
      ...SCALES[o.zoom],
      columns: [
        { name: "text", label: "Record", tree: true, width: 228, template: (t: Record<string, unknown>) => t.group
          ? `<span class="sx-gt-dot" data-colour="${escapeHTML(String(t.colour ?? "grey"))}"></span><span class="sx-gt-group">${escapeHTML(String(t.text ?? ""))}</span><span class="sx-gt-count">${Number(t.count ?? 0)}</span>`
          : `<span class="sx-gt-title" title="${escapeHTML(String(t.text ?? ""))}">${escapeHTML(String(t.text ?? ""))}</span>${t.displayId ? `<span class="sx-gt-id">${escapeHTML(String(t.displayId))}</span>` : ""}` },
        ...(narrow ? [] : [
          { name: "start_date", label: "Start", width: 76, align: "left" },
          { name: "duration", label: "Days", width: 56, align: "right", template: (t: { start_date: Date; end_date: Date }) => String(Math.max(1, Math.round((+t.end_date - +t.start_date) / DAY))) },
        ]),
      ].map((c) => (narrow && c.name === "text" ? { ...c, width: 150 } : c)),
    });
    // A bar too short for its title carries it beside, the way a span carries its dates.
    const SHORT_DAYS: Record<TimelineZoom, number> = { day: 4, week: 21, month: 90 };
    const isShort = (s: Date, e: Date) => (+e - +s) / DAY < SHORT_DAYS[zoom];
    g.templates.task_text = (s, e, t) => (t.group || t.milestone || isShort(s, e) ? "" : escapeHTML(String(t.text ?? "")));
    // Escape puts the bar back, and a drop that changed nothing writes nothing. The engine keeps its own snapping
    // and auto-scroll.
    let dragId: string | number | null = null, landed: string | number | null = null, cancelled = false;
    let ghost: HTMLElement | null = null;
    const at = { x: 0, y: 0 };
    g.templates.task_class = (_s, _e, t) => `${t.group ? "sx-gt-span " : ""}${t.colour ? `wl-bar wl-bar-${String(t.colour)}` : "wl-bar"}`
      + `${t.milestone ? " sx-gt-diamond" : ""}${t.critical ? " sx-gt-critical" : ""}`
      + `${dragId !== null && t.id == dragId ? " sx-gt-dragging" : ""}${landed !== null && t.id == landed ? " sx-gt-landed" : ""}`;
    const short = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
    const days = (start: Date, end: Date) => { const n = Math.max(1, Math.round((+end - +start) / DAY)); return `${n} day${n === 1 ? "" : "s"}`; };
    g.templates.rightside_text = (start: Date, end: Date, t) => (t.group
      ? `<span class="sx-gt-span-name">${escapeHTML(String(t.text ?? ""))}</span> · ${short(start)} – ${short(new Date(+end - 1))} · ${days(start, end)}`
      : t.milestone || isShort(start, end) ? `<span class="sx-gt-beside">${escapeHTML(String(t.text ?? ""))}</span>` : "");
    g.templates.grid_row_class = (_s, _e, t) => (t.group ? "sx-gt-group-row" : "");
    g.templates.task_row_class = (_s, _e, t) => (t.group ? "sx-gt-group-row" : "");
    g.templates.scale_cell_class = (d: Date) => (sameDay(d, new Date()) ? "sx-gt-today-cell" : "");
    g.templates.timeline_cell_class = (_t: unknown, d: Date) => (d.getDay() === 0 || d.getDay() === 6) && zoom === "day" ? "sx-gt-weekend" : "";
    let syncing = false;
    // A stage's span is no record: Enter or a double click on it opens nothing.
    const open = (id: string | number) => { if (g.isTaskExists(id) && !(g.getTask(id) as { group?: boolean }).group) o.onOpen(String(id)); return false; };
    g.attachEvent("onBeforeLightbox", open);
    g.attachEvent("onTaskDblClick", open);
    const endDrag = () => { dragId = null; ghost?.remove(); ghost = null; };
    g.attachEvent("onBeforeTaskDrag", (id: string | number) => {
      dragId = id;
      cancelled = false;
      const bar = g.getTaskNode(id) as HTMLElement | null;
      if (bar?.parentElement) {
        ghost = document.createElement("div");
        ghost.className = "sx-gt-ghost";
        ghost.setAttribute("aria-hidden", "true");
        Object.assign(ghost.style, { left: `${bar.offsetLeft}px`, top: `${bar.offsetTop}px`, width: `${bar.offsetWidth}px`, height: `${bar.offsetHeight}px` });
        bar.parentElement.insertBefore(ghost, bar);
      }
      return true;
    });
    g.attachEvent("onBeforeTaskChanged", (id: string | number, _mode: string, before: { start_date?: Date; end_date?: Date }) => {
      const t = g.getTask(id);
      const moved = +(t.start_date as Date) !== +(before.start_date ?? 0) || +(t.end_date as Date) !== +(before.end_date ?? 0);
      const keep = moved && !cancelled;
      endDrag();
      if (!keep) setTimeout(() => { if (g.isTaskExists(id)) g.refreshTask(id); });
      return keep;
    });
    const track = (e: MouseEvent) => { at.x = e.clientX; at.y = e.clientY; };
    const escape = (e: KeyboardEvent) => {
      if (dragId === null || e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      cancelled = true;
      // The engine finishes a drag on the page's mouseup: one here ends it where it stands, and the change is refused.
      document.body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: at.x, clientY: at.y }));
    };
    document.addEventListener("mousemove", track, { passive: true });
    window.addEventListener("keydown", escape, true);
    g.attachEvent("onAfterTaskDrag", (id: string | number) => {
      const t = g.getTask(id);
      landed = id;
      g.refreshTask(id);
      setTimeout(() => { if (landed === id) { landed = null; if (g.isTaskExists(id)) g.refreshTask(id); } }, 700);
      o.onChange(String(id), t.start_date as Date, t.end_date as Date);
    });
    g.attachEvent("onBeforeLinkAdd", (_id: string | number, l: { source: string | number; target: string | number; type: string }) => {
      if (syncing) return true;
      const type = DEP_TYPES[Number(l.type)];
      if (type) o.onLink(String(l.source), String(l.target), type);
      return false;
    });
    g.attachEvent("onBeforeLinkDelete", (_id: string | number, l: { source: string | number; target: string | number }) => {
      if (syncing) return true;
      o.onUnlink(String(l.source), String(l.target));
      return false;
    });
    let reference: GanttTask[] = [];
    let rows = 0; // every task is a row: groups are always open
    const parse = (tasks: GanttTask[], links: GanttLink[]) => {
      reference = tasks.filter((t) => t.baseline);
      rows = tasks.length;
      syncing = true;
      g.clearAll();
      g.parse({
        data: tasks.map((t) => t.group
          ? { id: t.id, text: t.text, type: "project", open: true, readonly: true, colour: t.colour, group: true, count: tasks.filter((c) => c.parent === t.id).length }
          : { id: t.id, text: t.text, start_date: t.start, end_date: t.end, colour: t.colour, milestone: t.milestone, critical: t.critical,
              displayId: [t.displayId, t.pinned && "Pinned", t.milestone && "Milestone", t.critical && "Critical", t.comparison].filter(Boolean).join(" · "), ...(t.parent ? { parent: t.parent } : {}) }),
        links: links.map((l) => ({ id: linkId(l), source: l.source, target: l.target, type: String(DEP_TYPES.indexOf(l.type ?? "fs")) })),
      });
      syncing = false;
    };
    applyRange();
    g.init(el);
    parse(o.tasks, o.links);
    // The engine applies a keyboard focus change on a timer and ignores every key until then, but the browser runs
    // a queued key press first, so it was dropped or acted from the row before. Each key in the chart first
    // settles the change that's waiting.
    const nav = (g as unknown as { $keyboardNavigation: { dispatcher: KeyDispatcher } }).$keyboardNavigation.dispatcher;
    let waiting: (() => void) | null = null;
    const delay = nav.delay;
    nav.delay = (run, ms) => { waiting = run; delay.call(nav, () => { waiting = null; run(); }, ms); };
    const settle = () => {
      if (!el.contains(document.activeElement)) return;
      const run = waiting;
      if (run) { waiting = null; nav.clearDelay(); nav._timeout = null; run(); }
      if (!nav.isEnabled()) nav.enable();
    };
    el.addEventListener("keydown", settle, true);
    // Near the last row held (by scrolling or the keyboard), ask for the next page.
    const NEAR = 40;
    const nearEnd = () => {
      if (!o.onNearEnd) return;
      // The host's own height is what's in view (the scroll state's inner height is the whole chart's).
      const shown = Math.ceil((g.getScrollState().y + el.clientHeight) / Number(g.config.row_height));
      if (shown >= rows - NEAR) o.onNearEnd();
    };
    g.attachEvent("onGanttScroll", nearEnd);
    // The engine leaves a mouse's Shift+wheel still. A trackpad's sideways swipe, and a Mac's Shift+wheel, arrive
    // as deltaX and the engine takes them.
    const sideways = (e: WheelEvent) => {
      if (!e.shiftKey || e.deltaX || !e.deltaY || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      g.scrollTo(g.getScrollState().x + e.deltaY * (e.deltaMode === 1 ? 40 : 1), null);
    };
    el.addEventListener("wheel", sideways, { capture: true, passive: false });
    // The marker plugin is not in the MIT edition, so today's line is one div placed from the engine's own
    // date-to-pixel map after every render.
    const drawToday = () => {
      const area = (g as unknown as { $task_data?: HTMLElement }).$task_data;
      if (!area) return;
      let line = area.querySelector<HTMLElement>(":scope > .sx-gt-today");
      if (!line) {
        line = document.createElement("div");
        line.className = "sx-gt-today";
        line.setAttribute("aria-hidden", "true");
        area.appendChild(line);
      }
      line.style.left = `${g.posFromDate(new Date())}px`;
      // Down every row, not only those in view: the layer is as tall as the window, so the line was scrolled away.
      line.style.height = `${Math.max(area.clientHeight, rows * Number(g.config.row_height))}px`;
      // Use the same date and row maps as the bars so the reference stays aligned on zoom and scroll.
      area.querySelectorAll(":scope > .sx-gt-reference").forEach((el) => el.remove());
      for (const t of reference) {
        if (!g.isTaskExists(t.id)) continue;
        const pos = g.getTaskPosition(g.getTask(t.id), t.baseline!.start, t.baseline!.end);
        const mark = document.createElement("div");
        mark.className = "sx-gt-reference";
        mark.setAttribute("aria-hidden", "true");
        Object.assign(mark.style, { left: pos.left + "px", top: pos.top + pos.height + 2 + "px", width: Math.max(4, pos.width) + "px" });
        area.appendChild(mark);
      }
    };
    g.attachEvent("onGanttRender", drawToday);
    g.attachEvent("onDataRender", drawToday);
    drawToday();
    const signature = (tasks: GanttTask[], links: GanttLink[], r: TimelineRange | null) => JSON.stringify([tasks, links, r]);
    let last = signature(o.tasks, o.links, range);
    const api = {
      // A live update re-reads the view even when nothing it shows changed: re-parsing would
      // drop the keyboard's active row (clearAll), so an unchanged set is skipped, and a real
      // one puts the active row (and focus, if it was in the chart) back.
      set(tasks: GanttTask[], links: GanttLink[], r: TimelineRange | null = null) {
        const next = signature(tasks, links, r);
        if (next === last) return;
        last = next;
        const scroll = g.getScrollState();
        const active = api.activeTaskId();
        const focused = el.contains(document.activeElement);
        range = r;
        applyRange();
        parse(tasks, links);
        g.scrollTo(scroll.x, scroll.y);
        if (active && g.isTaskExists(active)) {
          g.selectTask(active);
          if (focused) g.ext.keyboardNavigation?.focus?.({ type: "taskRow", id: active } as never); // a row node has no column
        }
      },
      activeTaskId() {
        settle(); // the view reads the row for a key before the listener above has run
        const node = g.ext.keyboardNavigation?.getActiveNode?.() as unknown as { id?: string | number } | undefined;
        const id = node && typeof node === "object" && node.id !== undefined && node.id !== null ? node.id : g.getSelectedId();
        return id === undefined || id === null || !g.isTaskExists(id) ? null : String(id);
      },
      setZoom(z: TimelineZoom) {
        zoom = z;
        Object.assign(g.config, SCALES[z]);
        applyRange();
        g.render();
      },
      today: () => g.showDate(new Date()),
      // A focus change still waiting would run on the destroyed instance.
      destroy: () => { el.removeEventListener("keydown", settle, true); el.removeEventListener("wheel", sideways, true); document.removeEventListener("mousemove", track); window.removeEventListener("keydown", escape, true); nav.clearDelay(); g.destructor(); },
    };
    return api;
  },
});
