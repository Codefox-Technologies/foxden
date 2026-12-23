import { createCalendar, DayGrid, destroyCalendar, Interaction, List, TimeGrid } from "@event-calendar/core";
import { flushSync } from "svelte";
import "@event-calendar/core/index.css";
import type { CalendarEngine, EngineEvent } from "./engine-types";
import { CALENDAR_DAY, hourTime } from "@/lib/core/workspace/clock";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const localIso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** Escaped: titles are user text. */
function eventHtml(title: string, displayId: string | undefined, time: string): string {
  return `${time ? `<span class="sx-ev-time">${esc(time)}</span>` : ""}<span class="sx-ev-title">${esc(title)}</span>${displayId ? `<span class="sx-ev-id">${esc(displayId)}</span>` : ""}`;
}
const toEc = ({ displayId, ...e }: EngineEvent) => ({ ...e, extendedProps: { displayId } });
const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "short" });

/** EventCalendar 5 (MIT, vkurko/calendar), mounted into a host element. */
export const calendarEngine: CalendarEngine = {
  mount(el, o) {
    // EventCalendar measures each event as it mounts it, and in a laid-out page every one of those reads forces a
    // layout. It mounts out of layout instead, its effects flushed there, and is shown again in the same task,
    // before any frame is drawn.
    const display = el.style.display;
    el.style.display = "none";
    // EventCalendar has no Escape of its own: Escape mid-drag lets the event go where it stands and the drop is
    // refused, which puts it back. The click that follows is swallowed.
    let dragging = false, cancelled = false;
    const at = { x: 0, y: 0 };
    const track = (e: PointerEvent) => { at.x = e.clientX; at.y = e.clientY; };
    const escape = (e: KeyboardEvent) => {
      if (!dragging || e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      cancelled = true;
      window.dispatchEvent(new PointerEvent("pointerup", { isPrimary: true, pointerType: "mouse", clientX: at.x, clientY: at.y, bubbles: true }));
      const swallow = (c: Event) => { c.stopPropagation(); c.preventDefault(); };
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 1500);
    };
    window.addEventListener("pointermove", track, { passive: true });
    window.addEventListener("keydown", escape, true);
    const cal = createCalendar(el, [DayGrid, TimeGrid, List, Interaction], {
      view: "dayGridMonth",
      date: o.date,
      locale: "en-GB",
      firstDay: (o.firstDay ?? 1) as 0 | 1 | 2 | 3 | 4 | 5 | 6,
      height: "auto",
      dayMaxEvents: true,
      // Sechura draws the toolbar (CalendarView); the engine's own is off.
      headerToolbar: { start: "", center: "", end: "" },
      dayHeaderFormat: { weekday: "short" },
      views: { timeGridWeek: { dayHeaderFormat: (d: Date) => ({ html: `<span class="sx-wd">${weekday.format(d)}</span><span class="sx-dn">${d.getDate()}</span>` }), columnWidth: "minmax(var(--sx-cal-day, 0px), 1fr)" } },
      flexibleSlotTimeLimits: true,
      slotMinTime: hourTime((o.day ?? CALENDAR_DAY).start),
      slotMaxTime: hourTime((o.day ?? CALENDAR_DAY).end),
      scrollTime: hourTime((o.day ?? CALENDAR_DAY).scroll),
      eventTimeFormat: { hour: "2-digit", minute: "2-digit", hour12: false },
      // A crowded day's "+N more" sits under the events it stands for.
      eventOrder: (a, b) => Number(String(a.id).startsWith("more:")) - Number(String(b.id).startsWith("more:")) || a.start.getTime() - b.start.getTime(),
      eventContent: (info) => ({ html: eventHtml(typeof info.event.title === "string" ? info.event.title : "", info.event.extendedProps?.displayId as string | undefined, info.event.allDay ? "" : info.timeText) }),
      editable: o.editable,
      // The engine's default is a full second.
      eventLongPressDelay: 350,
      eventDragStart: () => { dragging = true; cancelled = false; },
      eventDragStop: () => { dragging = false; },
      events: o.events.map(toEc),
      eventClick: (info) => o.onClick(String(info.event.id)),
      eventDidMount: (info) => o.onEventMount(String(info.event.id), info.el),
      datesSet: (info) => {
        o.onRange(info.start, info.end, info.view.type, info.view.title);
        // On a phone a week is wider than its box (app/views.css): it opens with today beside the hours.
        requestAnimationFrame(() => {
          const main = el.querySelector(".ec-main"), day = main?.querySelector(".ec-col-head.ec-today"), hours = main?.querySelector(".ec-header .ec-sidebar");
          if (main && day && hours) main.scrollLeft += day.getBoundingClientRect().left - hours.getBoundingClientRect().right;
        });
      },
      dateClick: (info) => { if (info.allDay && o.onDayClick) o.onDayClick(localIso(info.date), info.dayEl); },
      eventDrop: (info) => {
        if (cancelled) { cancelled = false; info.revert(); return; }
        void o.onChange(String(info.event.id), info.event.start, info.event.end).then((ok) => { if (!ok) info.revert(); });
      },
      eventResize: (info) => void o.onChange(String(info.event.id), info.event.start, info.event.end).then((ok) => { if (!ok) info.revert(); }),
    });
    try { flushSync(); } finally { el.style.display = display; }
    return {
      setEvents: (events) => void cal.setOption("events", events.map(toEc)),
      showDay: (day) => { cal.setOption("view", "listDay"); cal.setOption("date", day); },
      step: (dir) => void (dir < 0 ? cal.prev() : cal.next()),
      today: () => void cal.setOption("date", new Date()),
      setView: (view) => {
        const now = new Date(), cur = cal.getView();
        cal.setOption("view", view);
        if (now >= cur.currentStart && now < cur.currentEnd) cal.setOption("date", now);
      },
      destroy: () => { window.removeEventListener("pointermove", track); window.removeEventListener("keydown", escape, true); destroyCalendar(cal); },
    };
  },
};
