import { DIGITS_LOCALE, HOUSE_LOCALE } from './locale-defaults.ts';
import { CONVERSATION_MESSAGES, type ConversationMessages } from './messages/conversation.ts';
/** Conversation rules without a browser: calendar grouping, unread boundaries,
 * completed stream announcements and namespaced text drafts. File bytes stay local.
 */
export type ThreadTime = string | number | Date;
export type MessageStatus = 'sending' | 'failed' | 'sent' | 'read' | 'streaming';
export interface GroupableMessage { id: string; authorId: string; time: ThreadTime; note?: boolean; own?: boolean }

export function dayKey(at: ThreadTime, timeZone = 'UTC'): string {
  const parts = new Intl.DateTimeFormat(DIGITS_LOCALE, { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(at));
  const part = (name: string) => parts.find(p => p.type === name)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}
export function dayLabel(at: ThreadTime, now: ThreadTime, timeZone = 'UTC', locale = HOUSE_LOCALE, words: Pick<ConversationMessages, 'today' | 'yesterday'> = CONVERSATION_MESSAGES): string {
  const day = dayKey(at, timeZone), today = dayKey(now, timeZone);
  const difference = (Date.parse(today) - Date.parse(day)) / 86_400_000;
  if (difference === 0) return words.today;
  if (difference === 1) return words.yesterday;
  return new Intl.DateTimeFormat(locale, { timeZone, weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(at)).replace(',', '');
}
export function groupMessages<T extends GroupableMessage>(messages: readonly T[], { timeZone = 'UTC', firstUnreadId }: { timeZone?: string; firstUnreadId?: string } = {}): T[][] {
  const groups: T[][] = [];
  for (const message of messages) {
    const group = groups.at(-1), previous = group?.at(-1);
    const gap = previous ? +new Date(message.time) - +new Date(previous.time) : Infinity;
    if (previous && previous.authorId === message.authorId && !!previous.note === !!message.note && !!previous.own === !!message.own && gap >= 0 && gap <= 300_000 && message.id !== firstUnreadId && dayKey(previous.time, timeZone) === dayKey(message.time, timeZone)) group!.push(message);
    else groups.push([message]);
  }
  return groups;
}
export function splitUnread<T extends { id: string }>(messages: readonly T[], firstUnreadId?: string): { read: T[]; unread: T[] } {
  const index = messages.findIndex(m => m.id === firstUnreadId);
  return { read: messages.slice(0, index < 0 ? messages.length : index), unread: index < 0 ? [] : messages.slice(index) };
}
export function streamText(state: { text: string; done: boolean }, chunk: { delta?: string; text?: string; done?: boolean }): { text: string; done: boolean } {
  return state.done ? state : { text: chunk.text ?? state.text + (chunk.delta ?? ''), done: chunk.done ?? false };
}
export interface Announcement { id: string; text: string; status?: MessageStatus }
/** Call once with the initial history to seed seen, discarding its messages.
 * Pending messages are deliberately not seeded: their completion must be heard.
 */
export function completedMessages<T extends Announcement>(current: readonly T[], seen: ReadonlySet<string>): { messages: T[]; seen: Set<string> } {
  const next = new Set(seen), messages: T[] = [];
  for (const message of current) {
    if (next.has(message.id) || message.status === 'streaming' || message.status === 'sending') continue;
    next.add(message.id); messages.push(message);
  }
  return { messages, seen: next };
}
export function draftStorageKey(key: string, mode: 'reply' | 'note' = 'reply'): string {
  return `fx:composer:${encodeURIComponent(key)}:${mode}`;
}
interface DraftStore { get(key: string): string | null; set(key: string, value: string): boolean; remove(key: string): void }
export const readDraft = (store: DraftStore, key: string): string | null => store.get(key);
export const writeDraft = (store: DraftStore, key: string, value: string): void => { if (value) store.set(key, value); else store.remove(key); };
export const clearDraft = (store: DraftStore, key: string): void => store.remove(key);
export function canSend(text: string, fileCount = 0, blocked = false, maxLength?: number): boolean {
  return !blocked && (!!text.trim() || fileCount > 0) && (maxLength === undefined || text.length <= maxLength);
}

/** Compact conversation time with the full date and IANA zone kept in its tooltip. */
export function messageTime(at: ThreadTime, timeZone = 'UTC', locale = HOUSE_LOCALE, words: Pick<ConversationMessages, 'unknownTime'> = CONVERSATION_MESSAGES): { text: string; title: string; dateTime?: string } {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return { text: words.unknownTime, title: words.unknownTime };
  const text = new Intl.DateTimeFormat(locale, { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
  const full = new Intl.DateTimeFormat(locale, { timeZone, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(date);
  return { text, title: `${full} ${timeZone}`, dateTime: date.toISOString() };
}
/** Compares absolute minutes so repeated local times at a clock change still get a timestamp. */
export function sameMinute(previous: ThreadTime, current: ThreadTime): boolean {
  return Math.floor(+new Date(previous) / 60_000) === Math.floor(+new Date(current) / 60_000);
}
/** Only the viewer's messages carry delivery, with plain sent shown once at the group's end. */
export function deliveryVisible(own: boolean, status: MessageStatus, lastInGroup: boolean): boolean {
  return own && (lastInGroup || status !== 'sent');
}
