/** The words of key caps and the names a screen reader gives keys:
 * LocaleProvider's messages.keys. A Mac draws its modifiers as symbols (⌘ ⇧ ⌥),
 * which stay as they are. */
export interface KeysMessages {
  /** The caps printed off a Mac: Control (as in Ctrl K), Shift, Alt, Escape and the space bar. */
  ctrl: string;
  shift: string;
  alt: string;
  esc: string;
  space: string;
  /** What a screen reader says for each key. */
  controlName: string;
  commandName: string;
  altName: string;
  shiftName: string;
  enterName: string;
  escapeName: string;
  spaceName: string;
  upArrowName: string;
  downArrowName: string;
  leftArrowName: string;
  rightArrowName: string;
}

/** The English words, exactly as the library wrote them before they moved here. */
export const KEYS_MESSAGES: KeysMessages = {
  ctrl: 'Ctrl',
  shift: 'Shift',
  alt: 'Alt',
  esc: 'Esc',
  space: 'Space',
  controlName: 'Control',
  commandName: 'Command',
  altName: 'Alt',
  shiftName: 'Shift',
  enterName: 'Enter',
  escapeName: 'Escape',
  spaceName: 'Space',
  upArrowName: 'Up arrow',
  downArrowName: 'Down arrow',
  leftArrowName: 'Left arrow',
  rightArrowName: 'Right arrow',
};
