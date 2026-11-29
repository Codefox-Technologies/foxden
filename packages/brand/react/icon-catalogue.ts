import type { IconName } from "./icons";

/** The icon browser's categories, kept independent of React rendering.
 * Lucide's renamed exports remain searchable under their product import names.
 * Glyphs themselves have one home, the append-only ICONS record in icons.tsx.
 */
export const ICON_CATEGORIES = {
  Actions: [
    "link-2-off",
    "file-plus-2",
    "pencil-line",
    "archive", "archive-restore", "arrow-down-wide-narrow", "check", "check-check",
    "clipboard", "clipboard-paste", "copy", "download", "edit",
    "external", "external-link", "eye", "eye-off", "file-down",
    "filter", "focus", "funnel", "grip", "grip-vertical",
    "link", "link-2", "list-filter", "log-in", "log-out",
    "minimize-2", "minus", "mouse-pointer-2", "mouse-pointer-click", "pen-line",
    "pencil", "plus", "redo-2", "refresh", "refresh-cw",
    "replace", "rotate-ccw", "rotate-cw", "save", "scan-line",
    "search", "settings", "settings-2", "share-2", "signature",
    "sliders-horizontal", "sort", "split", "square-pen", "toggle-left",
    "toggle-right", "trash", "trash-2", "undo-2", "upload",
    "x",
  ],
  Objects: [
    "text-cursor-input",
    "calendar-heart",
    "clipboard-list",
    "files",
    "app-window", "blocks", "book-open", "bookmark", "briefcase",
    "brush", "building", "building-2", "cable", "calculator",
    "calendar", "calendar-check", "calendar-clock", "calendar-days", "calendar-off",
    "calendar-plus", "calendar-range", "calendar-x", "clock", "clock-3",
    "coffee", "compass", "component", "database", "file",
    "file-check-2", "file-check-corner", "file-clock", "file-pen-line", "file-plus",
    "file-search", "file-text", "fingerprint", "flag", "flame",
    "flask-conical", "folder", "folder-plus", "gavel", "globe",
    "hammer", "hourglass", "key", "key-round", "landmark",
    "layers", "layers-2", "library", "lock", "lock-keyhole",
    "map", "map-pin", "monitor", "notebook-pen", "notebook-text",
    "package", "paint-bucket", "palette", "paperclip", "pen-tool",
    "pencil-ruler", "plane", "plug", "rocket", "ruler",
    "server", "shapes", "shield", "shield-alert", "shield-check",
    "smartphone", "snowflake", "star", "tag", "tags",
    "target", "timer", "trophy", "unlock",
  ],
  People: [
    "agent", "bot", "bot-off", "contact-round", "handshake",
    "heart-handshake", "user", "user-check", "user-plus", "user-round",
    "user-x", "users",
  ],
  Communication: [
    "at-sign", "bell", "bell-off", "github", "headset",
    "inbox", "mail", "megaphone", "message", "message-circle",
    "message-square", "message-square-heart", "message-square-reply", "message-square-text", "messages",
    "messages-square", "mic", "mic-off", "phone", "phone-call",
    "phone-incoming", "phone-missed", "phone-off", "phone-outgoing", "send",
    "video",
  ],
  Data: [
    "bold", "italic", "underline", "strikethrough", "code", "text-quote", "heading-1", "heading-2", "heading-3", "pilcrow",
    "webhook",
    "activity", "chart-bar", "chart-column", "chart-line", "chart-no-axes-column",
    "chart-pie", "code-xml", "credit-card", "gauge", "git-branch",
    "hash", "list-checks", "list-ordered", "list-todo", "percent",
    "pie", "receipt", "route", "scale", "text",
    "trending-up", "type", "wallet", "workflow",
  ],
  Media: [
    "audio", "audio-lines", "disc-3", "headphones", "image",
    "monitor-play", "pause", "play", "recording", "skip",
    "stop", "volume", "volume-x",
  ],
  Status: [
    "square-check",
    "badge-check",
    "file-x",
    "alert", "alert-triangle", "asterisk", "badge", "ban",
    "bug", "check-circle", "circle", "circle-alert", "circle-check",
    "circle-dashed", "circle-dot", "circle-help", "circle-slash", "circle-x",
    "cloud-check", "contrast", "help", "info", "life-buoy",
    "loader-circle", "moon", "octagon-alert", "radar", "siren",
    "sparkles", "square", "square-check-big", "square-dashed", "sun",
    "triangle-alert", "warning", "wifi-off", "x-circle", "zap",
  ],
  Navigation: [
    "waypoints",
    "arrow-down", "arrow-down-left", "arrow-down-right", "arrow-left", "arrow-right",
    "arrow-right-circle", "arrow-right-left", "arrow-up", "arrow-up-left", "arrow-up-right",
    "board", "cards", "chevron-down", "chevron-left", "chevron-right",
    "chevron-up", "chevrons-down", "chevrons-left", "chevrons-right", "chevrons-up",
    "chevrons-up-down",
    "circle-arrow-right", "columns-2", "columns-3", "ellipsis", "grid-3x3",
    "history", "home", "kanban", "layout", "layout-dashboard",
    "layout-grid", "layout-list", "layout-template", "list", "menu",
    "more", "panel-left", "panel-left-close", "panel-right", "rows-3",
    "table", "table-2",
  ],
} as const satisfies Record<string, readonly IconName[]>;

const IMPORT_NAMES: Partial<Record<IconName, string>> = {
  "chart-column": "BarChart3",
  "circle-alert": "AlertCircle",
  "circle-check": "CheckCircle2",
  "circle-x": "XCircle",
  "code-xml": "Code2",
  "ellipsis": "MoreHorizontal",
  "file-check-corner": "FileCheck2",
  "loader-circle": "Loader2",
  "triangle-alert": "AlertTriangle",
};

const normalise = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Case, whitespace and hyphens do not affect matching; input order is retained. */
export function filterIconNames(names: readonly IconName[], query: string): IconName[] {
  const term = normalise(query);
  return names.filter(name => normalise(name).includes(term)
    || (IMPORT_NAMES[name]?.split(" ").some(alias => normalise(alias).includes(term)) ?? false));
}
