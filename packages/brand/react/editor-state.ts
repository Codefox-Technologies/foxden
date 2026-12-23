import type { IconName } from './icons';
import { logicalKey, type LocaleDirection } from './locale-defaults.ts';
import { EDITOR_MESSAGES, type EditorMessages } from './messages/editor.ts';
import { KEYS_MESSAGES, type KeysMessages } from './messages/keys.ts';

/**
 * Rich-text chrome without an engine: a product wires these to Tiptap's `isActive`, `can()` and `chain().focus()`,
 * so the library never depends on an editor. Shortcut labels are hints: the engine owns the bindings, and these
 * match Tiptap's defaults.
 */

export type EditorCommand = 'paragraph' | 'heading' | 'bold' | 'italic' | 'underline' | 'strike' | 'code' | 'bulletList' | 'orderedList' | 'blockquote' | 'link' | 'unlink' | 'undo' | 'redo';
export interface EditorAttrs {
  /** Heading level, for `heading`. */
  level?: 1 | 2 | 3;
  /** Link address, for `link`. */
  href?: string;
}
export interface EditorCommands {
  /** Whether the mark or block applies at the selection. */
  isActive(command: EditorCommand, attrs?: EditorAttrs): boolean;
  /** Whether the command would do anything now; undo with no history cannot. */
  can(command: EditorCommand, attrs?: EditorAttrs): boolean;
  /** Runs the command and returns focus to the text. */
  run(command: EditorCommand, attrs?: EditorAttrs): void;
  /** The link under the selection, so the link field opens filled in. */
  linkAt?(): string | undefined;
}
/** A toolbar item; `|` draws a separator and `text-style` the paragraph and heading menu. */
export type EditorTool = 'text-style' | 'bold' | 'italic' | 'underline' | 'strike' | 'code' | 'bulletList' | 'orderedList' | 'blockquote' | 'link' | 'undo' | 'redo' | '|';
type ButtonTool = Exclude<EditorTool, '|' | 'text-style'>;

export const EDITOR_TOOLS: readonly EditorTool[] = ['text-style', '|', 'bold', 'italic', 'underline', 'strike', 'code', '|', 'bulletList', 'orderedList', 'blockquote', '|', 'link', '|', 'undo', 'redo'];

/**
 * `toggle` tools report pressed; the rest are actions. `key` is the letter after Mod (and Shift). Editor reads
 * each name from messages.editor.tools.
 */
export const TOOLS: Record<ButtonTool, { label: string; icon: IconName; key: string; shift?: boolean; toggle: boolean }> = {
  bold: { label: EDITOR_MESSAGES.tools.bold, icon: 'bold', key: 'B', toggle: true },
  italic: { label: EDITOR_MESSAGES.tools.italic, icon: 'italic', key: 'I', toggle: true },
  underline: { label: EDITOR_MESSAGES.tools.underline, icon: 'underline', key: 'U', toggle: true },
  strike: { label: EDITOR_MESSAGES.tools.strike, icon: 'strikethrough', key: 'S', shift: true, toggle: true },
  code: { label: EDITOR_MESSAGES.tools.code, icon: 'code', key: 'E', toggle: true },
  bulletList: { label: EDITOR_MESSAGES.tools.bulletList, icon: 'list', key: '8', shift: true, toggle: true },
  orderedList: { label: EDITOR_MESSAGES.tools.orderedList, icon: 'list-ordered', key: '7', shift: true, toggle: true },
  blockquote: { label: EDITOR_MESSAGES.tools.blockquote, icon: 'text-quote', key: 'B', shift: true, toggle: true },
  link: { label: EDITOR_MESSAGES.tools.link, icon: 'link', key: 'K', toggle: false },
  undo: { label: EDITOR_MESSAGES.tools.undo, icon: 'undo-2', key: 'Z', toggle: false },
  redo: { label: EDITOR_MESSAGES.tools.redo, icon: 'redo-2', key: 'Z', shift: true, toggle: false },
};

/** The block styles in menu order; Editor names each from messages.editor.textStyles. */
export const TEXT_STYLES = [
  { value: 'paragraph', label: EDITOR_MESSAGES.textStyles.paragraph },
  { value: 'heading-1', label: EDITOR_MESSAGES.textStyles['heading-1'], level: 1 },
  { value: 'heading-2', label: EDITOR_MESSAGES.textStyles['heading-2'], level: 2 },
  { value: 'heading-3', label: EDITOR_MESSAGES.textStyles['heading-3'], level: 3 },
] as const;
export type TextStyle = (typeof TEXT_STYLES)[number]['value'];

/** The block style at the selection, for the menu's label. */
export function textStyleOf(commands: Pick<EditorCommands, 'isActive'>): TextStyle {
  for (const style of TEXT_STYLES) if ('level' in style && commands.isActive('heading', { level: style.level })) return style.value;
  return 'paragraph';
}
/** Applies a text style chosen in the menu. */
export function applyTextStyle(commands: Pick<EditorCommands, 'run'>, value: string): void {
  const style = TEXT_STYLES.find(item => item.value === value);
  if (!style) return;
  if ('level' in style) commands.run('heading', { level: style.level });
  else commands.run('paragraph');
}

/** "⌘B" on a Mac, "Ctrl+B" elsewhere. */
export function shortcutLabel(tool: ButtonTool, mac: boolean, keys: Pick<KeysMessages, 'ctrl' | 'shift'> = KEYS_MESSAGES): string {
  const { key, shift } = TOOLS[tool];
  return mac ? `⌘${shift ? '⇧' : ''}${key}` : `${keys.ctrl}+${shift ? `${keys.shift}+` : ''}${key}`;
}
/** The same chord in aria-keyshortcuts' grammar, so assistive technology can say it. */
export function ariaShortcut(tool: ButtonTool, mac: boolean): string {
  const { key, shift } = TOOLS[tool];
  return `${mac ? 'Meta' : 'Control'}+${shift ? 'Shift+' : ''}${key}`;
}

/**
 * Left and Right wrap, Home and End jump; Up and Down stay with a menu button. Under rtl ArrowLeft moves to the
 * next one.
 */
export function toolbarKey(input: string, count: number, current: number, direction: LocaleDirection = 'ltr'): number | null {
  if (count <= 0) return null;
  const key = logicalKey(input, direction);
  if (key === 'ArrowRight') return (current + 1) % count;
  if (key === 'ArrowLeft') return (current - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

/** Blank removes the link, a bare domain gains https://, and only web and mail addresses are allowed. */
export function linkHref(value: string, words: Pick<EditorMessages, 'webOrEmail' | 'fullAddress'> = EDITOR_MESSAGES): { href: string } | { remove: true } | { error: string } {
  const text = value.trim();
  if (!text) return { remove: true };
  const href = /^[a-z][a-z\d+.-]*:/i.test(text) ? text : /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text) ? `mailto:${text}` : `https://${text}`;
  try {
    const url = new URL(href);
    if (!['http:', 'https:', 'mailto:'].includes(url.protocol)) return { error: words.webOrEmail };
    if (url.protocol !== 'mailto:' && !url.hostname.includes('.') && url.hostname !== 'localhost') return { error: words.fullAddress };
    return { href };
  } catch {
    return { error: words.fullAddress };
  }
}
