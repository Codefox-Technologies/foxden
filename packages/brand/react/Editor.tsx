"use client";

import { useId, useState, useSyncExternalStore, type ComponentProps, type FormEvent, type KeyboardEvent } from 'react';
import { Button } from './controls';
import { Icon, type IconName } from './icons';
import { isMac } from './keys';
import { readingDirection, useLocale } from './locale';
import { Menu, MenuContent, MenuRadioGroup, MenuRadioItem, MenuTrigger, Popover, PopoverContent, PopoverTrigger, Tooltip } from './Popover';
import { cx } from './cx';
import {
  EDITOR_TOOLS, TEXT_STYLES, TOOLS, applyTextStyle, ariaShortcut, linkHref, shortcutLabel, textStyleOf, toolbarKey, type EditorCommands, type EditorTool,
} from './editor-state';
export type { EditorAttrs, EditorCommand, EditorCommands, EditorTool } from './editor-state';
export { EDITOR_TOOLS } from './editor-state';

const ITEM = '[data-editor-tool]';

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
