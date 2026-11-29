"use client";

import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentProps, type FormEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { ChoosingList } from './Combobox';
import { Button } from './controls';
import { Icon, type IconName } from './icons';
import { isMac } from './keys';
import { readingDirection, useLocale } from './locale';
import { place } from './overlay';
import { Menu, MenuContent, MenuRadioGroup, MenuRadioItem, MenuTrigger, Popover, PopoverContent, PopoverTrigger, Tooltip } from './Popover';
import { cx } from './cx';
import {
  BUBBLE_TOOLS, EDITOR_TOOLS, TEXT_STYLES, TOOLS, applyTextStyle, ariaShortcut, linkHref, shortcutLabel, textStyleOf, toolbarKey,
  type EditorCommands, type EditorTool,
} from './editor-state';
export type { EditorAttrs, EditorCommand, EditorCommands, EditorTool } from './editor-state';
export { BUBBLE_TOOLS, EDITOR_TOOLS, suggestionAria, suggestionKey } from './editor-state';

/** The text of an EditorFrame: the product's editable element takes this class beside fx-prose. */
export const EDITOR_CONTENT_CLASS = 'fx-prose fx-editor-content';
const ITEM = '[data-editor-tool]';

export interface EditorFrameProps extends ComponentProps<'div'> {
  /** Toolbar above the text, usually an EditorToolbar. */
  toolbar?: ReactNode;
  /** Words below the text, such as a save state or a word count. */
  footer?: ReactNode;
  /** Draws the frame's error edge; pair it with a FieldError that says why. */
  invalid?: boolean;
  /** Dims the frame while the text cannot be edited. */
  disabled?: boolean;
}
/** The field around a rich-text editor: its toolbar, the product's editable text (class EDITOR_CONTENT_CLASS) and an optional footer. Alt+F10 moves from the text to the toolbar. */
export function EditorFrame({ toolbar, footer, invalid, disabled, className, children, onKeyDown, ...props }: EditorFrameProps) {
  return <div {...props} className={cx('fx-editor', className)} data-invalid={invalid || undefined} data-disabled={disabled || undefined} onKeyDown={event => {
    onKeyDown?.(event);
    // Alt+F10 is the editors' common way from the text to its toolbar.
    if (event.defaultPrevented || !event.altKey || event.key !== 'F10') return;
    const stop = event.currentTarget.querySelector<HTMLElement>(`[role="toolbar"] ${ITEM}[tabindex="0"]`);
    if (stop) { event.preventDefault(); stop.focus(); }
  }}>
    {toolbar}
    {children}
    {footer != null && <div className="fx-editor-footer">{footer}</div>}
  </div>;
}

/** Focus back in the text the tools act on: the frame's editable element. */
function backToText(from: HTMLElement) {
  from.closest('.fx-editor')?.querySelector<HTMLElement>('.fx-editor-content, [contenteditable="true"]')?.focus();
}

/** One tab stop for the whole toolbar; arrows move between tools (APG toolbar). */
function useRoving() {
  const [stop, setStop] = useState(0);
  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>(ITEM)].filter(item => item.closest('[role="toolbar"]') === event.currentTarget);
    const at = items.indexOf(event.target as HTMLElement);
    if (at < 0 || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'Escape') { event.preventDefault(); backToText(event.currentTarget); return; }
    const next = toolbarKey(event.key, items.length, at, readingDirection(event.currentTarget));
    if (next === null) return;
    event.preventDefault();
    setStop(next);
    items[next]!.focus();
  };
  const focus = (event: { target: EventTarget; currentTarget: HTMLElement }) => {
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>(ITEM)].filter(item => item.closest('[role="toolbar"]') === event.currentTarget);
    const at = items.indexOf(event.target as HTMLElement);
    if (at >= 0) setStop(at);
  };
  return { stop, keyDown, focus };
}

function LinkTool({ commands, index, stop, disabled, mac }: { commands: EditorCommands; index: number; stop: number; disabled?: boolean; mac: boolean }) {
  const { editor: m, keys } = useLocale().messages;
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const current = commands.linkAt?.();
  const unavailable = disabled || (!commands.can('link') && !current);
  const errorId = useId();
  const apply = (event: FormEvent) => {
    event.preventDefault();
    const result = linkHref(value, m);
    if ('error' in result) { setError(result.error); return; }
    setOpen(false);
    if ('remove' in result) commands.run('unlink');
    else commands.run('link', { href: result.href });
  };
  return <Popover open={open} onOpenChange={next => { if (next && unavailable) return; setOpen(next); if (next) { setValue(current ?? ''); setError(''); } }}>
    <Tooltip content={<>{current ? m.editLink : m.tools.link} <kbd className="fx-kbd">{shortcutLabel('link', mac, keys)}</kbd></>}>
      <PopoverTrigger className="fx-editor-tool" data-editor-tool="" data-active={current ? '' : undefined} tabIndex={index === stop ? 0 : -1} aria-label={current ? m.editLink : m.tools.link} aria-keyshortcuts={ariaShortcut('link', mac)} aria-disabled={unavailable || undefined} onMouseDown={event => event.preventDefault()}>
        <Icon name="link" />
      </PopoverTrigger>
    </Tooltip>
    <PopoverContent className="fx-editor-link" aria-label={current ? m.editLink : m.addALink} side="bottom">
      <form onSubmit={apply} noValidate>
        <label className="fx-editor-link-label" htmlFor={`${errorId}-href`}>{m.linkAddress}</label>
        <input id={`${errorId}-href`} className="fx-input" type="text" inputMode="url" autoComplete="url" data-autofocus="" value={value} placeholder={m.linkPlaceholder} aria-invalid={!!error || undefined} aria-describedby={error ? errorId : undefined} onChange={event => { setValue(event.target.value); setError(''); }} />
        {error && <p id={errorId} className="fx-form-error" role="alert"><Icon name="alert" size={14} />{error}</p>}
        <div className="fx-editor-link-actions">
          {current && <Button type="button" size="sm" variant="ghost" onClick={() => { setOpen(false); commands.run('unlink'); }}><Icon name="link-2-off" />{m.removeLink}</Button>}
          <Button type="submit" size="sm" variant="primary">{current ? m.update : m.addLink}</Button>
        </div>
      </form>
    </PopoverContent>
  </Popover>;
}

const unchanging = () => () => {};
function Tools({ commands, tools, stop, disabled }: { commands: EditorCommands; tools: readonly EditorTool[]; stop: number; disabled?: boolean }) {
  // The server cannot know the platform: it says Control, and a Mac corrects it after hydration.
  const mac = useSyncExternalStore(unchanging, isMac, () => false);
  const { editor: m, keys } = useLocale().messages;
  let index = -1;
  return <>{tools.map((tool, position) => {
    if (tool === '|') return <span key={`separator-${position}`} className="fx-editor-separator" role="separator" aria-orientation="vertical" />;
    index += 1;
    const tabIndex = index === stop ? 0 : -1;
    if (tool === 'text-style') {
      const style = textStyleOf(commands);
      const label = m.textStyles[style];
      return <Menu key={tool}>
        <MenuTrigger className="fx-editor-tool fx-editor-style" data-editor-tool="" tabIndex={tabIndex} aria-label={m.textStyleOf(label)} aria-disabled={disabled || undefined} onMouseDown={event => event.preventDefault()} onClick={event => { if (disabled) event.preventDefault(); }}>
          <span>{label}</span><Icon name="chevron-down" />
        </MenuTrigger>
        <MenuContent aria-label={m.textStyle}>
          <MenuRadioGroup value={style} onValueChange={value => applyTextStyle(commands, value)}>
            {TEXT_STYLES.map(item => <MenuRadioItem key={item.value} value={item.value}><span className="fx-editor-style-sample" data-style={item.value}>{m.textStyles[item.value]}</span></MenuRadioItem>)}
          </MenuRadioGroup>
        </MenuContent>
      </Menu>;
    }
    if (tool === 'link') return <LinkTool key={tool} commands={commands} index={index} stop={stop} disabled={disabled} mac={mac} />;
    const { icon, toggle } = TOOLS[tool];
    const label = m.tools[tool];
    const unavailable = disabled || !commands.can(tool);
    return <Tooltip key={tool} content={<>{label} <kbd className="fx-kbd">{shortcutLabel(tool, mac, keys)}</kbd></>}>
      <button type="button" className="fx-editor-tool" data-editor-tool="" tabIndex={tabIndex} aria-label={label} aria-keyshortcuts={ariaShortcut(tool, mac)}
        aria-pressed={toggle ? commands.isActive(tool) : undefined} aria-disabled={unavailable || undefined}
        onMouseDown={event => event.preventDefault()} onClick={() => { if (!unavailable) commands.run(tool); }}>
        <Icon name={icon as IconName} />
      </button>
    </Tooltip>;
  })}</>;
}

export interface EditorToolbarProps extends Omit<ComponentProps<'div'>, 'children'> {
  /** The engine's answers: what is on at the selection, what can run, and run it. */
  commands: EditorCommands;
  /** Accessible name of the toolbar; defaults to Formatting. */
  label?: string;
  /** Tools in order, with '|' for a separator; defaults to text style, marks, lists and quote, link, undo and redo. */
  tools?: readonly EditorTool[];
  /** Makes every tool unavailable (still focusable, so it can be found) while the text is read only. */
  disabled?: boolean;
}
/** The formatting toolbar: one tab stop, arrows between tools, pressed states read from the engine, Escape back to the text. Re-render it on every selection change. */
export function EditorToolbar({ commands, label, tools = EDITOR_TOOLS, disabled, className, onKeyDown, onFocus, ...props }: EditorToolbarProps) {
  const roving = useRoving();
  const m = useLocale().messages.editor;
  return <div {...props} role="toolbar" aria-label={label ?? m.formatting} aria-disabled={disabled || undefined} className={cx('fx-editor-toolbar', className)}
    onKeyDown={event => { onKeyDown?.(event); roving.keyDown(event); }} onFocus={event => { onFocus?.(event); roving.focus(event); }}>
    <Tools commands={commands} tools={tools} stop={roving.stop} disabled={disabled} />
  </div>;
}

/** A selection's rectangle in viewport pixels, as DOMRect or Tiptap's posToDOMRect gives it. */
export type SelectionRect = { top: number; left: number; bottom: number; right: number; width: number; height: number };
export interface EditorBubbleProps extends Omit<ComponentProps<'div'>, 'children'> {
  /** The engine's answers, as for EditorToolbar. */
  commands: EditorCommands;
  /** The selection's rectangle; null, or an empty selection, hides the bubble. */
  rect: SelectionRect | null;
  /** Accessible name; defaults to Format selection. */
  label?: string;
  /** Tools in order; defaults to the marks and link. */
  tools?: readonly EditorTool[];
}
/** The marks beside a selection, for pointer users: it never takes focus, keeps the selection when pressed, and is a toolbar Alt+F10 reaches when no fixed toolbar is drawn. */
export function EditorBubble({ commands, rect, label, tools = BUBBLE_TOOLS, className, style, onKeyDown, onFocus, ...props }: EditorBubbleProps) {
  const m = useLocale().messages.editor;
  const panel = useRef<HTMLDivElement>(null);
  const roving = useRoving();
  const shown = !!rect && rect.width > 0;
  useLayoutEffect(() => {
    const node = panel.current;
    if (!node) return;
    if (!shown) { if (node.matches(':popover-open')) node.hidePopover?.(); return; }
    if (!node.matches(':popover-open')) node.showPopover?.();
    const spot = place(rect!, { width: node.offsetWidth, height: node.offsetHeight }, { width: window.innerWidth, height: window.innerHeight }, { side: 'top', align: 'center', offset: 8 });
    node.style.top = `${spot.top}px`;
    node.style.left = `${spot.left}px`;
    node.dataset.side = spot.side;
  }, [shown, rect?.top, rect?.left, rect?.width, rect?.height]);
  return <div {...props} ref={panel} popover="manual" role="toolbar" aria-label={label ?? m.formatSelection} hidden={!shown || undefined} className={cx('fx-editor-bubble', className)} style={style}
    onMouseDown={event => event.preventDefault()} onKeyDown={event => { onKeyDown?.(event); roving.keyDown(event); }} onFocus={event => { onFocus?.(event); roving.focus(event); }}>
    {shown && <Tools commands={commands} tools={tools} stop={roving.stop} />}
  </div>;
}

export interface EditorSuggestion {
  /** Stable value returned when the suggestion is picked. */
  value: string;
  /** Name shown in the list. */
  label: string;
  /** Second line, such as what a block does or a person's role. */
  detail?: string;
  /** Glyph beside a slash command. */
  icon?: IconName;
  /** Shown but not pickable. */
  disabled?: boolean;
}
export interface EditorSuggestionsProps {
  /** Listbox id; the editable points aria-controls and aria-activedescendant at it (see suggestionAria). */
  id: string;
  /** Accessible name of the list, such as Blocks or People to mention. */
  label: string;
  /** The editable element, which keeps focus while the list is open. */
  anchor: RefObject<HTMLElement | null>;
  /** The caret's rectangle in viewport pixels; the list opens below it. */
  caret: Pick<SelectionRect, 'left' | 'bottom'>;
  /** Matching suggestions in order; the product filters by the typed query. */
  options: readonly EditorSuggestion[];
  /** Zero-based index of the highlighted suggestion. */
  active: number;
  /** Called with an index when the pointer moves over a suggestion. */
  onActive: (index: number) => void;
  /** Called with the suggestion clicked or picked with Enter or Tab. */
  onPick: (option: EditorSuggestion) => void;
  /** Words when nothing matches; defaults to No matches found. */
  emptyText?: string;
  /** Custom row, such as a Person for a mention; otherwise its icon, label and detail. */
  renderOption?: (option: EditorSuggestion) => ReactNode;
}
/** A slash-command or mention list at the caret, on the suite's ChoosingList. The editor keeps focus and drives it with suggestionKey from its own keydown. */
export function EditorSuggestions({ id, label, anchor, caret, options, active, onActive, onPick, emptyText, renderOption }: EditorSuggestionsProps) {
  const [point, setPoint] = useState<{ left: number; top: number }>();
  useLayoutEffect(() => {
    const box = anchor.current?.getBoundingClientRect();
    if (box) setPoint({ left: caret.left - box.left, top: caret.bottom - box.top });
  }, [anchor, caret.left, caret.bottom]);
  if (!point) return null;
  return <ChoosingList id={id} label={label} anchor={anchor} point={point} options={options} active={active} onActive={onActive} emptyText={emptyText}
    onPick={option => onPick(options.find(item => item.value === option.value)!)}
    renderOption={option => {
      const item = options.find(entry => entry.value === option.value)!;
      return renderOption?.(item) ?? <span className="fx-editor-suggestion">{item.icon && <span className="fx-editor-suggestion-tile" aria-hidden="true"><Icon name={item.icon} /></span>}<span className="fx-editor-suggestion-text"><span>{item.label}</span>{item.detail && <small>{item.detail}</small>}</span></span>;
    }} />;
}
