import { z } from "zod/v3";

/**
 * Client-safe. A preference changes only what its owner sees or is told: never configuration, never
 * another person's, never in the workspace file. Keys are a family name, then up to three `:`-separated
 * parts. `legacy` names the localStorage key a family replaces, which a browser hands over once
 * (lib/ui/preferences.ts).
 */
const boardKeys = z.array(z.string().min(1).max(100)).max(200);
/** `reminder` always reaches your inbox; push and the digest are yours to turn off. */
const NOTIFICATION_KINDS = ["mention", "assigned", "reply", "comment_on_followed", "stage_changed_on_followed", "approval", "automation", "reminder", "request", "shared"] as const;
export type NotificationKindKey = (typeof NOTIFICATION_KINDS)[number];
export { NOTIFICATION_KINDS };

const channels = z.object({ inbox: z.boolean().optional(), email: z.boolean().optional(), push: z.boolean().optional() }).strict();
export type NoticeChannel = "inbox" | "email" | "push";
const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "a time as HH:MM");
const validZone = (tz: string): boolean => { try { new Intl.DateTimeFormat("en-GB", { timeZone: tz }); return true; } catch { return false; } };
/**
 * From and to as wall times in `zone`; a span past midnight wraps (22:00 to 07:00). In them nothing is
 * pushed, and nothing held is sent afterwards.
 */
export const QuietHours = z.object({ from: HHMM, to: HHMM, zone: z.string().min(1).max(64).refine(validZone, "a time zone") }).strict()
  .refine((q) => q.from !== q.to, "different from and to times");
export type QuietHoursT = z.infer<typeof QuietHours>;
export const NotificationPrefs = z.object({
  /** Off for a channel when false; absent means on. */
  kinds: z.record(z.enum(NOTIFICATION_KINDS), channels).optional(),
  /** Absent: commenting only. */
  follow: z.object({ created: z.boolean().optional(), assigned: z.boolean().optional(), commented: z.boolean().optional() }).strict().optional(),
  quiet: QuietHours.optional(),
}).strict();
export type NotificationPrefsT = z.infer<typeof NotificationPrefs>;

export const MY_WORK_GROUPS = ["due", "stage"] as const;

export const PresencePrefs = z.object({ share: z.boolean().optional() }).strict();
export type PresencePrefsT = z.infer<typeof PresencePrefs>;
/** Absent: yes. */
export const sharesPresence = (p: PresencePrefsT | null | undefined): boolean => p?.share !== false;

interface Family { schema: z.ZodTypeAny; parts: number; legacy?: (parts: string[]) => string }
export const PREFERENCE_FAMILIES = {
  /** Favourite boards, by key, in the order starred (the rail's pins: `sechura:sidebar-pinned`, as hrefs). */
  favourites: { schema: boardKeys, parts: 0, legacy: () => "sechura:sidebar-pinned" },
  /** Collapsed groups of a board's view, as the table keys them (`sechura:collapsed:<board>:<view>`). */
  collapsed: { schema: z.array(z.string().max(300)).max(500), parts: 2, legacy: ([b, v]) => `sechura:collapsed:${b}:${v}` },
  /** Folded kanban columns of a board's view, by stage key (`sechura:kanban-folded:<board>:<view>`). */
  folded: { schema: z.array(z.string().max(100)).max(200), parts: 2, legacy: ([b, v]) => `sechura:kanban-folded:${b}:${v}` },
  /** Column widths on a view for someone who can't save it (`sechura:widths:<board>:<view>`). */
  widths: { schema: z.record(z.string().max(100), z.number().int().min(60).max(800)), parts: 2, legacy: ([b, v]) => `sechura:widths:${b}:${v}` },
  /** By section name (`sechura:card-folds:<board>`). */
  card_folds: { schema: z.array(z.string().max(200)).max(100), parts: 1, legacy: ([b]) => `sechura:card-folds:${b}` },
  /** True: this person has hidden the phases at the top of the board. */
  phases_hidden: { schema: z.boolean(), parts: 1 },
  my_work: { schema: z.object({ group: z.enum(MY_WORK_GROUPS).optional(), done: z.boolean().optional() }).strict(), parts: 0 },
  notifications: { schema: NotificationPrefs, parts: 0 },
  /** The waiting change sets this person has read, or cleared, under the bell (lib/core/inbox/changes.ts). */
  changes_seen: { schema: z.object({ read: z.array(z.string().uuid()).max(50), cleared: z.array(z.string().uuid()).max(50) }).strict(), parts: 0 },
  /** Whether others are shown that you're here (absent: shown). You still see them. */
  presence: { schema: PresencePrefs, parts: 0 },
} satisfies Record<string, Family>;
export type PreferenceFamily = keyof typeof PREFERENCE_FAMILIES;

const PART = /^[a-z0-9_.]{1,100}$/;

/** A key's family and parts, or null when it isn't one Sechura keeps. */
export function parsePreferenceKey(key: string): { family: PreferenceFamily; parts: string[] } | null {
  const [family, ...parts] = key.split(":");
  const f = (PREFERENCE_FAMILIES as Record<string, Family>)[family ?? ""];
  if (!f || parts.length !== f.parts || !parts.every((p) => PART.test(p))) return null;
  return { family: family as PreferenceFamily, parts };
}

export function checkPreference(key: string, value: unknown): { ok: true; value: unknown } | { ok: false; message: string } {
  const k = parsePreferenceKey(key);
  if (!k) return { ok: false, message: `There's no preference "${key.slice(0, 80)}".` };
  const r = PREFERENCE_FAMILIES[k.family].schema.safeParse(value);
  if (!r.success) return { ok: false, message: `That isn't a value "${k.family}" can keep: ${r.error.issues[0]?.message ?? "invalid"}.` };
  return { ok: true, value: r.data };
}

/** Only ever about boards the person can read. */
export const BOARD_LIST_FAMILIES: readonly PreferenceFamily[] = ["favourites"];
export const BOARD_PART_FAMILIES: readonly PreferenceFamily[] = ["collapsed", "folded", "widths", "card_folds", "phases_hidden"];

export const prefKey = (family: PreferenceFamily, ...parts: string[]) => [family, ...parts].join(":");

/** Absent: yes. Off for the inbox is off everywhere, but a reminder you set always reaches your inbox. */
export const wantsNotice = (p: NotificationPrefsT | null | undefined, kind: string, channel: NoticeChannel): boolean => {
  const k = p?.kinds?.[kind as NotificationKindKey];
  const inbox = kind === "reminder" || k?.inbox !== false;
  return channel === "inbox" ? inbox : inbox && k?.[channel] !== false;
};

export function inQuietHours(q: QuietHoursT | null | undefined, at: Date): boolean {
  if (!q) return false;
  let local: string;
  try { local = new Intl.DateTimeFormat("en-GB", { timeZone: q.zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at); }
  catch { return false; }
  return q.from < q.to ? local >= q.from && local < q.to : local >= q.from || local < q.to;
}

export const followsWhen = (p: NotificationPrefsT | null | undefined, event: "created" | "assigned" | "commented"): boolean =>
  p?.follow?.[event] ?? event === "commented";
