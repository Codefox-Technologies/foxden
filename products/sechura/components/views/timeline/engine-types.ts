import type { DepType } from "@/lib/core/schedule/model";

/**
 * The seam between TimelineView and dhtmlx-gantt, so tests can pass a fake; ./engine.ts is the real one. Bars
 * run [start, end) in local time. A link runs from the bar a record waits for (`source`) to the record that
 * waits (`target`): finish-to-start.
 */
export interface GanttTask {
  id: string; text: string; start: Date; end: Date; colour: string | null;
  displayId?: string;
  /** A group span (a stage): its bar runs from its first child's start to its last child's end. */
  group?: boolean;
  parent?: string;
  pinned?: boolean;
  milestone?: boolean;
  critical?: boolean;
  baseline?: TimelineRange;
  comparison?: "Added" | "Moved";
}
/** Zoom: what one column of the chart is. */
export type TimelineZoom = "day" | "week" | "month";
export interface GanttLink { source: string; target: string; type?: DepType }
/** [start, end) in local time; null fits the bars. */
export interface TimelineRange { start: Date; end: Date }
export interface TimelineMountOptions {
  tasks: GanttTask[];
  links: GanttLink[];
  /** No dragging at all (the viewer can't edit). */
  readOnly: boolean;
  /** Links can be drawn and removed (there is a dependency field and the viewer can edit). */
  linksEditable: boolean;
  onOpen: (id: string) => void;
  /** A bar dragged or resized; the view re-sets the tasks either way. */
  onChange: (id: string, start: Date, end: Date) => void;
  onLink: (source: string, target: string, type?: DepType) => void;
  onUnlink: (source: string, target: string) => void;
  zoom: TimelineZoom;
  /** Null fits the bars. */
  range?: TimelineRange | null;
  /** The chart scrolled (or the keyboard moved) to near its last row: time to load the next page. */
  onNearEnd?: () => void;
}
export interface TimelineHandle {
  set(tasks: GanttTask[], links: GanttLink[], range?: TimelineRange | null): void;
  /** The row the engine's keyboard navigation is on (its rows aren't DOM-focusable), or null. */
  activeTaskId(): string | null;
  setZoom(zoom: TimelineZoom): void;
  today(): void;
  destroy(): void;
}
export interface TimelineEngine { mount(el: HTMLElement, options: TimelineMountOptions): TimelineHandle }
