"use client";

import { useEffect, useId, useRef, useState, type ComponentProps, type FormEvent, type ReactNode } from 'react';
import { MentionsTextarea, type MentionPerson } from './Mentions';
import { Attachment } from './Attachment';
import { FileDrop, type FileDropProps } from './FileDrop';
import { Segmented } from './Filter';
import { Button, IconButton } from './controls';
import { Icon } from './icons';
import { SubmitChordHint, SUBMIT_CHORD_ARIA, useChordFormSubmit } from './submit-chord';
import { safeSession } from './storage';
import { cx } from './cx';
import { useLocale } from './locale';
import { canSend, clearDraft, completedMessages, draftStorageKey, readDraft, writeDraft, type Announcement } from './thread-state';

export type ComposerMode = 'reply' | 'note';
export interface ComposerSubmission {
  /** Text snapshot taken at submit time. */
  text: string;
  /** Accepted local files; the caller owns their upload. */
  files: File[];
  /** Audience selected when this submission started. */
  mode: ComposerMode;
  /** Native form entries, including the current files and audience. */
  formData: FormData;
}
export interface ComposerProps extends Omit<ComponentProps<'form'>, 'onSubmit' | 'defaultValue'> {
  /** Native textarea name; also prefixes the Files and Mode form entries. */
  name: string;
  /** Sends the snapshot; resolve to clear it or reject to retain text and files for retry. */
  onSubmit: (draft: ComposerSubmission) => void | Promise<void>;
  /** Session draft key including workspace, viewer and conversation ids; restores controlled text through onValueChange. */
  draftKey?: string;
  /** Empty-field prompt; defaults to Write a reply…. */
  placeholder?: string;
  /** Accessible textarea and form name; defaults to Message. */
  label?: string;
  /** Prints the label above the frame; defaults to a visually hidden label. */
  showLabel?: boolean;
  /** Sender name for the optional Replying as metadata in the top row. */
  replyingAs?: string;
  /** Controlled message text; omitted uses internal state. */
  value?: string;
  /** Initial uncontrolled text for the initial mode; defaults to empty. */
  defaultValue?: string;
  /** Receives edits, restored drafts, mode switches and successful clears. */
  onValueChange?: (value: string) => void;
  /** Disables editing, attachments and sending; defaults to false. */
  disabled?: boolean;
  /** Keeps the text readable while preventing edits and sending; defaults to false. */
  readOnly?: boolean;
  /** Native character limit in UTF-16 code units; omitted has no limit. */
  maxLength?: number;
  /** Counts the text the way its destination does (a social network's graphemes, an address as a fixed length); with `max`, the count it draws and the limit Send keeps to. Omitted counts UTF-16 units. */
  measure?: (text: string) => number;
  /** The destination's limit, in `measure`'s units: typing may pass it (the count turns red, as a soft limit does) but Send is off past it. Use it in place of maxLength. */
  max?: number;
  /** People offered after @; defaults to no suggestions. */
  people?: readonly MentionPerson[];
  /** Shows the Reply and Internal note audience switch; defaults to false. */
  allowNotes?: boolean;
  /** Controlled audience; omitted uses internal mode state. */
  mode?: ComposerMode;
  /** Initial uncontrolled audience; defaults to reply. */
  defaultMode?: ComposerMode;
  /** Receives an audience chosen in the switch. */
  onModeChange?: (mode: ComposerMode) => void;
  /** Enables file picking, dropping and pasting; defaults to true. */
  attachments?: boolean;
  /** Accepted extensions or MIME types and maximum bytes per file; omitted accepts any file. */
  fileRules?: Pick<FileDropProps, 'accept' | 'maxSize'>;
  /** Who reads what is sent, under the field; defaults to the visitor or the team by mode. False hides it, for a composer with one reader (an assistant). */
  audience?: ReactNode | false;
  /** Textarea attributes and ref; rows defaults to 3 and maxRows to 8. */
  textareaProps?: Omit<ComponentProps<typeof MentionsTextarea>, 'people' | 'value' | 'defaultValue' | 'onValueChange' | 'name'>;
}
/** Composes replies or private notes with mentions, validated files, separate session drafts and native chord submission. */
export function Composer(props: ComposerProps) {
  return <ComposerForm key={props.draftKey ?? ''} {...props} />;
}
function ComposerForm({ name, onSubmit, draftKey, placeholder, label: suppliedLabel, showLabel = false, replyingAs, value, defaultValue = '', onValueChange,
  disabled, readOnly, maxLength, measure, max, people = [], allowNotes, mode: controlledMode, defaultMode = 'reply', onModeChange, attachments = true, fileRules, audience, textareaProps,
  className, onKeyDown, onDrop, onPaste, onDragOver, onReset, children, ...props }: ComposerProps) {
  const m = useLocale().messages.conversation, label = suppliedLabel ?? m.messageLabel;
  const [ownMode, setMode] = useState<ComposerMode>(defaultMode), mode = controlledMode ?? ownMode;
  const initialControl = useRef({ value, mode, onValueChange });
  const defaults = useRef({ reply: mode === 'reply' ? defaultValue : '', note: mode === 'note' ? defaultValue : '' });
  const [texts, setTexts] = useState(defaults.current);
  const [fileRevision, setFileRevision] = useState(0);
  const [files, setFiles] = useState<Record<ComposerMode, File[]>>({ reply: [], note: [] });
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [ready, setReady] = useState(!draftKey);
  const sending = useRef(false), mounted = useRef(false), picker = useRef<HTMLDivElement>(null), field = useRef<HTMLTextAreaElement>(null);
  const auto = useId(), errorId = `${auto}-error`, inputId = textareaProps?.id ?? `${auto}-input`, text = value ?? texts[mode];
  const blocked = disabled || readOnly || busy || !ready;
  const measured = max !== undefined ? { measure: measure ?? ((t: string) => t.length), max } : undefined;
  const sendable = canSend(text, files[mode].length, !!blocked, maxLength, measured);
  const limit = max ?? maxLength, used = measured ? measured.measure(text) : text.length;
  const chord = useChordFormSubmit(sendable);
  const keyFor = (audience: ComposerMode) => draftKey ? draftStorageKey(draftKey, audience) : undefined;
  useEffect(() => {
    mounted.current = true;
    if (draftKey) {
      const reply = readDraft(safeSession, draftStorageKey(draftKey, 'reply'));
      const note = readDraft(safeSession, draftStorageKey(draftKey, 'note'));
      setTexts({ reply: reply ?? defaults.current.reply, note: note ?? defaults.current.note });
      const initial = initialControl.current, restored = initial.mode === 'reply' ? reply : note;
      if (initial.value !== undefined && restored !== null) initial.onValueChange?.(restored);
    }
    setReady(true);
    return () => { mounted.current = false; };
  }, [draftKey]);
  useEffect(() => {
    if (ready && value !== undefined && draftKey) writeDraft(safeSession, draftStorageKey(draftKey, mode), value);
  }, [value, ready, draftKey, mode]);
  function change(next: string) {
    setTexts(previous => ({ ...previous, [mode]: next })); onValueChange?.(next);
    const key = keyFor(mode); if (key) writeDraft(safeSession, key, next);
    setError('');
  }
  // Through FileDrop's own selection and validation. This also lets a paste in the textarea attach files.
  function transferFiles(incoming: File[]) {
    if (blocked || !attachments || !incoming.length) return;
    const transfer = new DataTransfer();
    for (const file of incoming) transfer.items.add(file);
    picker.current?.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current || !sendable) return;
    const snapshot = { text, files: [...files[mode]], mode, formData: new FormData(event.currentTarget) };
    // Removed chips must not remain in the native picker's last FileList.
    snapshot.formData.delete(`${name}Files`);
    snapshot.files.forEach(file => snapshot.formData.append(`${name}Files`, file));
    const key = keyFor(mode);
    sending.current = true; setBusy(true); setError('');
    try {
      await onSubmit(snapshot);
      if (key && readDraft(safeSession, key) === text) clearDraft(safeSession, key);
      if (!mounted.current) return;
      setTexts(previous => ({ ...previous, [mode]: '' }));
      setFiles(previous => ({ ...previous, [mode]: [] }));
      setFileRevision(revision => revision + 1);
      onValueChange?.('');
      field.current?.focus();
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : m.sendError);
    } finally {
      sending.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return <div className="fx-composer-frame"><label className={showLabel ? 'fx-composer-label' : 'fx-visually-hidden'} htmlFor={inputId}>{label}</label><form {...props} className={cx('fx-composer', className)} data-note={mode === 'note' || undefined} data-disabled={disabled || undefined} data-readonly={readOnly || undefined} aria-label={props['aria-label'] ?? label} aria-busy={busy || undefined}
    onSubmit={submit} onKeyDown={event => { onKeyDown?.(event); if (!event.defaultPrevented && !event.nativeEvent.isComposing) chord(event); }}
    onDragOver={event => { onDragOver?.(event); if (!event.defaultPrevented && attachments && event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
    onDrop={event => { onDrop?.(event); if (event.defaultPrevented || picker.current?.contains(event.target as Node)) return; if (attachments && event.dataTransfer.files.length) { event.preventDefault(); transferFiles([...event.dataTransfer.files]); } }}
    onPaste={event => { onPaste?.(event); if (event.defaultPrevented || picker.current?.contains(event.target as Node)) return; if (attachments && event.clipboardData.files.length) { event.preventDefault(); transferFiles([...event.clipboardData.files]); } }}
    onReset={event => { onReset?.(event); if (event.defaultPrevented) return; if (busy) { event.preventDefault(); return; } setTexts(defaults.current); setFiles({ reply: [], note: [] }); setFileRevision(revision => revision + 1); setError(''); onValueChange?.(defaults.current[mode]); for (const audience of ['reply', 'note'] as const) { const key = keyFor(audience); if (key) writeDraft(safeSession, key, defaults.current[audience]); } }}>
    {(allowNotes || replyingAs) && <div className="fx-composer-head">{allowNotes ? <fieldset className="fx-composer-modes" disabled={!!blocked}><legend className="fx-visually-hidden">{m.audience}</legend><Segmented label={m.audience} size="sm" value={mode} options={[{ value: 'reply', label: m.reply }, { value: 'note', label: m.note, icon: <Icon name="lock" size={14} /> }]} onValueChange={next => { if (blocked) return; const audience = next as ComposerMode; setTexts(previous => ({ ...previous, [mode]: text })); setMode(audience); onModeChange?.(audience); onValueChange?.(texts[audience]); setError(''); }} /></fieldset> : null}{replyingAs && <span className="fx-composer-sender">{m.replyingAs(replyingAs)}</span>}</div>}
    <input type="hidden" name={`${name}Mode`} value={mode} />
    {!!files[mode].length && <div className="fx-message-attachments">{files[mode].map((file, index) => <Attachment key={`${file.name}-${index}`} name={file.name} size={file.size} type={file.type} disabled={!!blocked} onRemove={() => { setFiles(previous => ({ ...previous, [mode]: previous[mode].filter((_, i) => i !== index) })); setFileRevision(revision => revision + 1); }} />)}</div>}
    <MentionsTextarea {...textareaProps} ref={node => { field.current = node; if (typeof textareaProps?.ref === 'function') return textareaProps.ref(node); if (textareaProps?.ref) textareaProps.ref.current = node; }} className={cx('fx-composer-input', textareaProps?.className)} people={people} name={name} id={inputId} label={undefined} value={text} onValueChange={change} placeholder={placeholder ?? m.placeholder} autoGrow rows={textareaProps?.rows ?? 3} maxRows={textareaProps?.maxRows ?? 8} maxLength={limit} measure={measured?.measure} showCount={limit !== undefined && used >= Math.max(0, limit - Math.min(100, Math.ceil(limit * .1)))} disabled={disabled || !ready} readOnly={readOnly || busy} aria-invalid={!!error || textareaProps?.['aria-invalid']} aria-describedby={[textareaProps?.['aria-describedby'], error && errorId].filter(Boolean).join(' ') || undefined} />
    {error && <p className="fx-composer-error" id={errorId} role="alert"><Icon name="alert" size={14} />{error}</p>}
    {children}
    {attachments && <FileDrop {...fileRules} key={`${mode}-${fileRevision}`} ref={picker} className="fx-composer-attach" tabIndex={-1} name={`${name}Files`} multiple label={m.attachFiles} disabled={!!blocked} onReject={() => { picker.current?.querySelector<HTMLInputElement>('input[type="file"]')?.setCustomValidity(''); }} onFiles={incoming => setFiles(previous => ({ ...previous, [mode]: [...previous[mode], ...incoming] }))} />}
    <footer className="fx-composer-footer">
      {audience === false ? <span className="fx-composer-audience" /> : <span className="fx-composer-audience">{audience ?? <><Icon name={mode === 'note' ? 'lock' : 'eye'} size={14} />{mode === 'note' ? m.noteAudience : m.replyAudience}</>}</span>}
      <div className="fx-composer-actions">
        {attachments && <IconButton type="button" className="fx-btn-sm" aria-label={m.attachFiles} disabled={!!blocked} onClick={() => picker.current?.querySelector<HTMLInputElement>('input[type="file"]')?.click()}><Icon name="paperclip" /></IconButton>}
        <Button type="submit" variant="primary" size="sm" disabled={!sendable} loading={busy} aria-keyshortcuts={SUBMIT_CHORD_ARIA}><Icon name="send" />{mode === 'note' ? m.addNote : m.send}<SubmitChordHint className="fx-kbd" /></Button>
      </div>
    </footer>
  </form></div>;
}

/** Owns thread scrolling and announces completed messages once while keeping streaming history quiet. */
export function ThreadViewport({ label, className, children, ref, onScroll, ...props }: ComponentProps<'div'> & {
  /** Accessible name of the polite log and scroll region. */
  label: string;
}) {
  const m = useLocale().messages.conversation;
  const root = useRef<HTMLDivElement>(null), content = useRef<HTMLDivElement>(null), pinned = useRef(true);
  const [unseen, setUnseen] = useState(false), [announcements, setAnnouncements] = useState<Announcement[]>([]);
  useEffect(() => {
    const viewport = root.current, history = content.current;
    if (!viewport || !history) return;
    const ids = new WeakMap<Element, string>(); let serial = 0;
    const read = (): Announcement[] => [...history.querySelectorAll<HTMLElement>('[data-thread-message]')].map(node => {
      if (!ids.has(node)) ids.set(node, `local-${serial++}`);
      return { id: node.dataset.threadMessage || ids.get(node)!, status: node.dataset.messageStatus as Announcement['status'], text: `${node.getAttribute('aria-label') ?? ''}: ${node.innerText}` };
    });
    let rows = read(), seen = completedMessages(rows, new Set()).seen;
    let previousIds = rows.map(m => m.id), previousHeight = viewport.scrollHeight;
    viewport.scrollTop = viewport.scrollHeight;
    const update = () => {
      rows = read();
      const firstOld = previousIds[0], oldEnd = previousIds.at(-1);
      const prepended = firstOld && rows.findIndex(row => row.id === firstOld) > 0;
      const oldEndIndex = rows.findIndex(row => row.id === oldEnd);
      const appended = rows.length > 0 && (oldEndIndex >= 0 ? oldEndIndex < rows.length - 1 : !oldEnd);
      // Older history is readable but is not new conversation activity.
      if (prepended) for (const row of rows.slice(0, rows.findIndex(row => row.id === firstOld))) seen.add(row.id);
      // A virtual Thread draws history as the reader scrolls to it, and marks it: never news.
      for (const node of history.querySelectorAll<HTMLElement>('[data-thread-history]')) if (node.dataset.threadMessage) seen.add(node.dataset.threadMessage);
      const next = completedMessages(rows, seen); seen = next.seen;
      if (next.messages.length) setAnnouncements(next.messages);
      if (pinned.current) viewport.scrollTop = viewport.scrollHeight;
      else {
        if (prepended) viewport.scrollTop += viewport.scrollHeight - previousHeight;
        if (appended || next.messages.length) setUnseen(true);
      }
      previousIds = rows.map(m => m.id); previousHeight = viewport.scrollHeight;
    };
    const observer = new MutationObserver(update);
    observer.observe(history, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['data-message-status'] });
    const resize = new ResizeObserver(() => { if (pinned.current) viewport.scrollTop = viewport.scrollHeight; previousHeight = viewport.scrollHeight; });
    resize.observe(history);
    return () => { observer.disconnect(); resize.disconnect(); };
  }, []);
  return <div className="fx-thread-frame">
    <div {...props} ref={node => { root.current = node; if (typeof ref === 'function') return ref(node); if (ref) ref.current = node; }} className={cx('fx-thread', className)} role="log" aria-label={label} aria-live="polite" aria-relevant="additions" tabIndex={props.tabIndex ?? 0} onScroll={event => { onScroll?.(event); const node = event.currentTarget; pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < 32; if (pinned.current) setUnseen(false); }}>
      <div ref={content} className="fx-thread-content" aria-live="off">{children}</div>
      <div className="fx-visually-hidden" aria-atomic="false">{announcements.map(message => <p key={message.id}>{message.text}</p>)}</div>
    </div>
    {unseen && <Button className="fx-thread-jump" size="sm" type="button" onClick={() => { if (root.current) { pinned.current = true; root.current.scrollTop = root.current.scrollHeight; root.current.focus({ preventScroll: true }); } setUnseen(false); }}><Icon name="chevron-down" />{m.jumpToLatest}</Button>}
  </div>;
}
