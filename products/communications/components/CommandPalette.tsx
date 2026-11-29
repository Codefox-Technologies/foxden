"use client";
import { useMemo, useRef } from "react";
import { CheckCircle2, Clock, RotateCcw, UserPlus, type LucideIcon } from "lucide-react";
import type { ConversationSummary, StaffWorkspace } from "@/lib/client/types";
import { api } from "@/lib/client/api";
import { conversationCommands, type ConversationCommandId } from "@/lib/client/commands";
import type { PaletteCommand as SuiteCommand, PaletteSource } from "@/packages/brand/react/CommandPalette";
import { Avatar } from "@/packages/brand/react/Avatar";
import { statusChip } from "./list-view";

/**
 * What Culpeo lends the suite palette (`packages/brand/react/CommandPalette`):
 * the open conversation's actions, the conversations themselves and the
 * server search. The dialog, the ranking, recents, scopes and the keys are
 * the suite's.
 */

// Commands name a lucide component rather than an element, as they always have.
export type PaletteCommand = Omit<SuiteCommand, "icon"> & { icon?: LucideIcon };

// What the page underneath lends the palette. Every field is optional: off the
// inbox there is no open conversation and no list, and a picked conversation
// opens the inbox on it.
export type PaletteScope = {
  items?: ConversationSummary[];
  selected?: string | null;
  openConversation?: (id: string) => void;
  runAction?: (id: ConversationCommandId) => void;
  commands?: PaletteCommand[];
};

const ACTION_ICONS: Record<ConversationCommandId, LucideIcon> = {
  assign: UserPlus,
  resolve: CheckCircle2,
  reopen: RotateCcw,
  waiting: Clock,
};
// The single keys the inbox already answers to, shown where they apply.
const ACTION_KEYS: Partial<Record<ConversationCommandId, string[]>> = { resolve: ["e"] };

export const withIcon = ({ icon: Icon, ...command }: PaletteCommand): SuiteCommand => ({
  ...command,
  icon: Icon && <Icon size={16} />,
});

/** The palette's options for the page underneath: sections, scopes and sources. */
export function useCulpeoPalette(
  workspace: StaffWorkspace,
  scope: PaletteScope,
  openConversation: (id: string) => void,
  general: PaletteCommand[],
) {
  const userId = workspace.user.id;
  const headers = { "X-Communications-User": userId };

  const row = (item: ConversationSummary): SuiteCommand => ({
    id: `conversation:${item.id}`,
    group: "Conversations",
    label: item.contactName,
    hint: item.subject,
    leading: <Avatar name={item.contactName} size="xs" />,
    trailing: <span className={statusChip(item.status)}>{item.status}</span>,
    search: [
      item.contactEmail ?? "",
      item.preview,
      item.assigneeName ?? "",
      item.status,
      workspace.inboxes.find((inbox) => inbox.id === item.inboxId)?.name ?? "",
    ],
    run: () => openConversation(item.id),
  });

  // The server search matches literally and reaches conversations the loaded
  // pages do not hold. Off the inbox there is no loaded list at all, so the
  // first page is fetched (once a minute at most) for the fuzzy match to walk.
  const latest = useRef<{ at: number; page: Promise<ConversationSummary[]> }>(undefined);
  const rowRef = useRef(row);
  rowRef.current = row;
  const hasItems = !!scope.items;
  const sources = useMemo<PaletteSource[]>(
    () => [
      // A failed search rejects, and the palette says so in place with `failed` (a toast would sit under it).
      Object.assign(
        async (term: string, signal: AbortSignal) => {
          const search = api<{ items: ConversationSummary[] }>(
            `/conversations?${new URLSearchParams({ search: term })}`,
            { signal, headers },
          ).then((page) => page.items);
          // Awaited below; this only stops the wait on `pool` from reporting it as unhandled meanwhile.
          search.catch(() => undefined);
          if (!hasItems && (!latest.current || Date.now() - latest.current.at > 60_000))
            latest.current = {
              at: Date.now(),
              page: api<{ items: ConversationSummary[] }>("/conversations", { headers }).then((page) => page.items),
            };
          const pool = hasItems ? [] : await latest.current!.page.catch(() => []);
          return [...pool, ...(await search)].map((item) => rowRef.current(item));
        },
        { failed: "Conversations could not be searched." },
      ),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hasItems, userId],
  );

  const selected = scope.selected ?? null;
  // The list row answers at once; the action itself re-reads before it writes.
  const open = scope.items?.find((item) => item.id === selected);
  const actions: SuiteCommand[] =
    open && scope.runAction
      ? conversationCommands(open, workspace.user).map((command) => {
          const Icon = ACTION_ICONS[command.id];
          return {
            id: `action:${command.id}`,
            group: "Conversation",
            label: command.label,
            hint: open.contactName,
            icon: <Icon size={16} />,
            keys: ACTION_KEYS[command.id],
            search: [open.contactName, open.subject],
            run: () => scope.runAction?.(command.id),
          };
        })
      : [];

  return {
    commands: [
      ...actions,
      ...(scope.commands ?? []).map(withIcon),
      ...(scope.items ?? []).map(row),
      ...general.map(withIcon),
    ],
    sources,
    groups: ["Conversation", "Conversations", "View", "Inboxes"],
    idleHidden: ["View", "Inboxes"],
    idleLimit: { Conversations: 5 },
    scopes: [
      { prefix: ">", label: "Commands", groups: ["Conversation", "View", "Inboxes", "Pages", "General"] },
      { prefix: "@", label: "Conversations", groups: ["Conversations"] },
    ],
    recentKey: "communications:palette-recent",
    placeholder: "Search conversations, pages and actions…",
  };
}
