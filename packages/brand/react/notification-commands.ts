/**
 * The bell's commands, for the command palette: a module-level registry, so neither has to be wired to the other.
 * A mounted `NotificationBell` registers itself. Products draw the bell twice (the rail head and the phone bar,
 * one hidden), so a command goes to the bell on screen when it runs (`visible`, asked at call time), else to the
 * last one mounted.
 */

/** What the palette can do with the bell. */
export type NotificationCommands = {
  /** Opens the bell's panel. */
  open: () => void;
  /** Opens the notification settings modal; absent when the bell has no settings. */
  openSettings?: () => void;
  /** Marks every row read. */
  markAllRead: () => void;
  /** Unread rows, for the palette row's hint and whether Mark all read is offered. */
  unread: number;
};

/** One bell's registration: its commands, and whether it is on screen right now. */
export type NotificationCommandsEntry = NotificationCommands & {
  /** True when this bell's trigger is drawn (not inside a hidden rail or phone bar); omitted counts as visible. */
  visible?: () => boolean;
};

let entries: NotificationCommandsEntry[] = [];
let snapshot: NotificationCommands | null = null;
const listeners = new Set<() => void>();

/** The bell a command goes to: the last visible one, else the last mounted. */
function pick(want?: (entry: NotificationCommandsEntry) => boolean): NotificationCommandsEntry | undefined {
  const able = want ? entries.filter(want) : entries;
  return able.filter((entry) => entry.visible?.() ?? true).at(-1) ?? able.at(-1);
}

function rebuild(): void {
  snapshot = entries.length
    ? {
        unread: Math.max(...entries.map((entry) => entry.unread)),
        open: () => pick()?.open(),
        markAllRead: () => pick()?.markAllRead(),
        openSettings: entries.some((entry) => entry.openSettings) ? () => pick((entry) => Boolean(entry.openSettings))?.openSettings?.() : undefined,
      }
    : null;
  for (const listen of listeners) listen();
}

/** Registers a bell's commands; returns the unregister, so it drops straight into a useEffect. */
export function registerNotificationCommands(entry: NotificationCommandsEntry): () => void {
  entries = [...entries, entry];
  rebuild();
  return () => {
    entries = entries.filter((other) => other !== entry);
    rebuild();
  };
}

/** The commands as the palette offers them, or null when no bell is mounted. Stable between changes. */
export function getNotificationCommands(): NotificationCommands | null {
  return snapshot;
}

/** Called after every register and unregister (`useSyncExternalStore`'s subscribe). */
export function subscribeNotificationCommands(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
