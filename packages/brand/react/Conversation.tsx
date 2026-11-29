import { Children, cloneElement, Fragment, isValidElement, useCallback, useMemo, useRef, type ComponentProps, type ReactNode } from 'react';
import { Avatar } from './Avatar';
import { Attachment, type AttachmentProps } from './Attachment';
import { Icon } from './icons';
import { Button } from './controls';
import { cx } from './cx';
import { ThreadViewport } from './Composer';
import { HOUSE_LOCALE } from './locale-defaults';
import { useLocale } from './locale';
import { CONVERSATION_MESSAGES, type ConversationMessages } from './messages/conversation';
import { dayKey, dayLabel, groupMessages, messageTime, sameMinute, deliveryVisible, type MessageStatus, type ThreadTime } from './thread-state';
import { useVirtualRows, virtualChildren } from './use-virtual-rows';
import { rowPosition, shouldVirtualise, type VirtualSetting } from './virtual-rows';

/** Conversation identity shared by messages and author groups. */
export interface MessageAuthor {
  /** Stable identity for grouping; defaults to the display name when omitted. */
  id?: string;
  /** Display name beside the face. */
  name: string;
  /** Identifies a visitor, colleague or machine author. */
  kind: 'person' | 'visitor' | 'agent';
  /** Face image URL; missing or failed images use initials. */
  avatar?: string | null;
  /** Stored person hue passed to Avatar; omitted uses its name-based tone. */
  hue?: ComponentProps<typeof Avatar>['hue'];
}
export interface MessageProps extends ComponentProps<'article'> {
  /** Person, visitor or agent responsible for this message. */
  author: MessageAuthor;
  /** Aligns the viewer's message to the end and enables delivery metadata; defaults to false. */
  own?: boolean;
  /** Message instant as a Date, ISO string or epoch milliseconds. */
  time: ThreadTime;
  /** IANA display zone; defaults to UTC, with the zone and full date in the time tooltip. */
  timeZone?: string;
  /** Delivery or streaming state; defaults to sent. */
  status?: MessageStatus;
  /** Displays a private team note on a quiet dashed ground; defaults to false. */
  note?: boolean;
  /** Adds an Edited label; defaults to false. */
  edited?: boolean;
  /** Omits the repeated face and name; MessageGroup sets this for later messages. */
  continuation?: boolean;
  /** Shows the time; defaults to false for a continuation, otherwise true. */
  showTime?: boolean;
  /** Enables plain sent metadata for the last own message; defaults to true outside a group. */
  lastInGroup?: boolean;
  /** Failure explanation; omitted uses a generic delivery error. */
  error?: string;
  /** Retries a failed message; omit to hide Retry. */
  onRetry?: () => void;
  /** Provenance below an agent's bubble; omitted renders no machine line. */
  machineLine?: ReactNode;
  /** Files displayed inside the bubble; omitted renders no attachments. */
  attachments?: readonly AttachmentProps[];
  /** The conversation's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. Its times are written in the lang attribute's locale, else en-GB. */
  words?: Partial<ConversationMessages>;
}
export type ThreadMessage = MessageProps & {
  /** Stable message identity used for grouping, unread boundaries and announcements. */
  id: string;
};
export interface ThreadProps extends ComponentProps<'div'> {
  /** Accessible name of the polite conversation log. */
  label: string;
  /** Ordered history with stable ids; omitted lets children compose the whole thread. */
  messages?: readonly ThreadMessage[];
  /** Inserts an unread divider before this message and starts a new author group. */
  firstUnreadId?: string;
  /** Reference instant for Today and Yesterday; defaults to the current time. */
  now?: ThreadTime;
  /** IANA zone for day labels and message times; defaults to LocaleProvider's zone, else UTC. */
  timeZone?: string;
  /** Draws only the messages near the viewport once there are more than 200, or more than the number given; the newest group stays drawn so live replies are still announced, and each drawn message states its position in the whole thread. Omitted draws every message. */
  virtual?: VirtualSetting;
  /** The conversation's words for its dividers, groups and messages, over LocaleProvider's. Thread keeps state, so it renders in a client tree and reads the provider: its day names follow the lang attribute, else the provider's locale; each message's times follow its lang, else en-GB. */
  words?: Partial<ConversationMessages>;
}
type ThreadRow = { key: string; day?: string; unread?: boolean; group?: number };
/** Groups conversation history by day and author while preserving scroll position and announcing completed replies. */
export function Thread({ label, messages, firstUnreadId, now = new Date(), timeZone: ownZone, virtual, words: ownWords, children, ...props }: ThreadProps) {
  // Thread holds state, so it is never a server component and can read the provider; its parts below still take words for the server.
  const context = useLocale();
  const words = { ...context.messages.conversation, ...ownWords }, m = words, locale = props.lang || context.locale;
  const timeZone = ownZone ?? context.timeZone ?? 'UTC';
  const groups = useMemo(() => groupMessages((messages ?? []).map(m => ({ ...m, authorId: m.author.id ?? m.author.name })), { timeZone, firstUnreadId }), [messages, timeZone, firstUnreadId]);
  const total = messages?.length ?? 0;
  const windowed = shouldVirtualise(total, virtual);
  // Windowed, history is drawn as the reader scrolls to it, and the viewport must
  // not announce it as news. A message is live only when it arrived after every
  // message this Thread had already seen; older history loaded above is not.
  const known = useRef<Set<string> | null>(null), live = useRef(new Set<string>());
  if (windowed) {
    const ids = messages!.map(message => message.id);
    if (!known.current) known.current = new Set(ids);
    else {
      let last = -1;
      ids.forEach((id, index) => { if (known.current!.has(id)) last = index; });
      ids.forEach((id, index) => { if (!known.current!.has(id)) { if (index > last) live.current.add(id); known.current!.add(id); } });
    }
  }
  // The rows a window is cut from: day dividers, the unread divider and author groups.
  // To the minute, so a default `now` (a new Date each render) does not redo the rows.
  const nowKey = Math.floor(+new Date(now) / 60_000) * 60_000;
  const { threadRows, bases } = useMemo(() => {
    const threadRows: ThreadRow[] = [], bases: number[] = [];
    if (!windowed) return { threadRows, bases };
    let day: string | undefined, base = 0;
    groups.forEach((group, index) => {
      const first = group[0]!, key = dayKey(first.time, timeZone);
      if (key !== day) threadRows.push({ key: `day-${first.id}`, day: dayLabel(first.time, nowKey, timeZone, locale, m) });
      day = key;
      if (first.id === firstUnreadId) threadRows.push({ key: 'unread', unread: true });
      threadRows.push({ key: first.id, group: index });
      bases[index] = base;
      base += group.length;
    });
    return { threadRows, bases };
  }, [windowed, groups, timeZone, firstUnreadId, nowKey, locale, m.today, m.yesterday]);
  const keyOf = useCallback((index: number) => threadRows[index]!.key, [threadRows]);
  const rows = useVirtualRows({ count: threadRows.length, enabled: windowed, estimate: 88, edge: 'end', tail: 1, anchor: false, keyOf });
  const row = (index: number) => {
    const { key, day, unread, group } = threadRows[index]!;
    if (group === undefined) return <ThreadDivider key={key} unread={unread} words={words}>{day}</ThreadDivider>;
    const items = groups[group]!;
    return <MessageGroup key={key} label={m.messagesFrom(items[0]!.author.name)}>
      {items.map(({ authorId: _authorId, ...message }, k) => <Message {...message} key={message.id} timeZone={message.timeZone ?? timeZone} lang={message.lang ?? props.lang} words={message.words ?? words} {...rowPosition(bases[group]! + k, total)} data-thread-history={live.current.has(message.id) ? undefined : ''} />)}
    </MessageGroup>;
  };
  let previousDay: string | undefined;
  return <ThreadViewport {...props} label={label}>
    {windowed ? <div ref={rows.container} style={{ display: 'contents', ...rows.style }}>{virtualChildren(rows.plan, 'div', row)}</div> : groups.map(group => {
      const first = group[0]!, day = dayKey(first.time, timeZone), showDay = day !== previousDay;
      previousDay = day;
      return <Fragment key={first.id}>
        {showDay && <ThreadDivider>{dayLabel(first.time, now, timeZone, locale, m)}</ThreadDivider>}
        {first.id === firstUnreadId && <ThreadDivider unread words={words} />}
        <MessageGroup label={m.messagesFrom(first.author.name)}>
          {group.map(({ authorId: _authorId, ...message }) => <Message {...message} key={message.id} timeZone={message.timeZone ?? timeZone} lang={message.lang ?? props.lang} words={message.words ?? words} />)}
        </MessageGroup>
      </Fragment>;
    })}
    {children}
  </ThreadViewport>;
}
/** Groups direct Message children under one author, repeating only changed minutes and final delivery metadata. */
export function MessageGroup({ label, className, children, ...props }: ComponentProps<'div'> & {
  /** Accessible name of this author group; omitted leaves the group unnamed. */
  label?: string;
}) {
  const items = Children.toArray(children);
  return <div {...props} role="group" aria-label={label} className={cx('fx-message-group', className)}>{items.map((child, index) => {
    if (!isValidElement<MessageProps>(child) || child.type !== Message) return child;
    const previous = items[index - 1], next = items[index + 1];
    const hasPrevious = isValidElement<MessageProps>(previous) && previous.type === Message;
    return cloneElement(child, {
      continuation: child.props.continuation ?? hasPrevious,
      showTime: child.props.showTime ?? (!hasPrevious || !sameMinute(previous.props.time, child.props.time) || previous.props.timeZone !== child.props.timeZone),
      lastInGroup: child.props.lastInGroup ?? !(isValidElement(next) && next.type === Message),
    });
  })}</div>;
}
function MessageTime({ at, timeZone, locale, words }: { at: ThreadTime; timeZone?: string; locale?: string; words: ConversationMessages }) {
  const time = messageTime(at, timeZone, locale, words);
  return <time dateTime={time.dateTime} title={time.title}>{time.text}</time>;
}
/** Displays a message with compact identity, own-message delivery, private notes, attachments and agent provenance. */
export function Message({ author, own, time, timeZone = 'UTC', status = 'sent', note, edited, continuation, showTime = !continuation, lastInGroup = true, error, onRetry, machineLine, attachments, words, className, children, ...props }: MessageProps) {
  const m = { ...CONVERSATION_MESSAGES, ...words }, locale = props.lang || HOUSE_LOCALE;
  const delivery = deliveryVisible(!!own, status, lastInGroup) && (!note || status !== 'sent' && status !== 'read');
  const deliveryText = m.delivery[status] ?? m.delivery.failed;
  return <article {...props} className={cx('fx-message', className)} aria-label={props['aria-label'] ?? (note ? m.noteLabel(author.name) : author.name)} data-thread-message={props.id ?? ''} data-message-status={status} data-agent={author.kind === 'agent' || undefined} data-own={own || undefined} data-note={note || undefined} data-continuation={continuation || undefined}>
    {!note && <Avatar className="fx-message-avatar" name={author.name} image={author.avatar} hue={author.hue} size="sm" mark={author.kind === 'agent' ? <Icon name="agent" /> : undefined} />}
    <div className="fx-message-content">
      {!note && (!continuation || showTime || delivery || edited) && <header className="fx-message-meta">
        {(!continuation || showTime) && <span className="fx-message-identity">
          {!continuation && <span className="fx-message-name" title={author.name}>{author.name}</span>}
          {showTime && <MessageTime at={time} timeZone={timeZone} locale={locale} words={m} />}
        </span>}
        {!continuation && author.kind === 'agent' && <span className="fx-message-kind"><Icon name="agent" size={12} />{m.agent}</span>}
        {delivery && <span className="fx-message-status"><Icon name={status === 'failed' ? 'alert' : status === 'sending' || status === 'streaming' ? 'clock' : 'check'} size={12} />{deliveryText}</span>}
        {edited && <span>{m.edited}</span>}
      </header>}
      <div className="fx-message-bubble">
        {note && <header className="fx-message-note"><Icon name="lock" size={14} /><span><strong>{author.name}</strong>{' '}{m.internalNote}</span><MessageTime at={time} timeZone={timeZone} locale={locale} words={m} /></header>}
        <div className="fx-message-body">{children}{status === 'streaming' && <span className="fx-message-caret" aria-hidden="true" />}</div>
        {!!attachments?.length && <div className="fx-message-attachments">{attachments.map((attachment, index) => <Attachment {...attachment} key={`${attachment.name}-${index}`} />)}</div>}
        {note && (delivery || edited) && <div className="fx-message-meta">{delivery && <span className="fx-message-status"><Icon name={status === 'failed' ? 'alert' : 'clock'} size={12} />{deliveryText}</span>}{edited && <span>{m.edited}</span>}</div>}
        {status === 'failed' && <div className="fx-message-error"><Icon name="alert" size={14} /><span>{error ?? m.sendFailed}</span>{onRetry && <Button type="button" size="sm" onClick={onRetry}>{m.retry}</Button>}</div>}
      </div>
      {author.kind === 'agent' && machineLine && <div className="fx-machine-line"><Icon name="agent" size={14} />{machineLine}</div>}
    </div>
  </article>;
}
/** Separates calendar days or the first unread message with a labelled hairline. */
export function ThreadDivider({ unread, words, className, children, ...props }: ComponentProps<'div'> & {
  /** Uses the unread treatment and defaults its label to New messages; defaults to false. */
  unread?: boolean;
  /** The conversation's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<ConversationMessages>;
}) {
  return <div {...props} className={cx('fx-thread-divider', className)} data-unread={unread || undefined}><span>{children ?? (unread ? words?.newMessages ?? CONVERSATION_MESSAGES.newMessages : undefined)}</span></div>;
}
/** Displays a centred system event with an optional compact timestamp. */
export function ThreadEvent({ time, timeZone = 'UTC', words, className, children, ...props }: ComponentProps<'div'> & {
  /** Optional event instant as a Date, ISO string or epoch milliseconds. */
  time?: ThreadTime;
  /** IANA display zone; defaults to UTC. */
  timeZone?: string;
  /** The conversation's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. Its time is written in the lang attribute's locale, else en-GB. */
  words?: Partial<ConversationMessages>;
}) {
  return <div {...props} className={cx('fx-thread-event', className)}>{children}{time !== undefined && <MessageTime at={time} timeZone={timeZone} locale={props.lang || HOUSE_LOCALE} words={{ ...CONVERSATION_MESSAGES, ...words }} />}</div>;
}
/** Announces who is typing and displays quiet dots that stop under reduced motion. */
export function TypingIndicator({ name, words, className, ...props }: ComponentProps<'div'> & {
  /** Display name of the person currently typing. */
  name: string;
  /** The conversation's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<ConversationMessages>;
}) {
  return <div {...props} className={cx('fx-typing', className)} role="status"><span>{(words?.typing ?? CONVERSATION_MESSAGES.typing)(name)}</span><span className="fx-typing-dots" aria-hidden="true"><span /><span /><span /></span></div>;
}
