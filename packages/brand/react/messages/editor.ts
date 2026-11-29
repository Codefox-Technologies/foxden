/** The words of the rich-text editor's chrome (Editor and editor-state):
 * LocaleProvider's messages.editor. A function receives what it must place in
 * the sentence, so a translation can reorder or pluralise it. Shortcut key
 * caps (Ctrl, Shift, ⌘) are the keyboard's own and do not move here. */
export interface EditorMessages {
  /** Each toolbar button's name, by tool. */
  tools: { bold: string; italic: string; underline: string; strike: string; code: string; bulletList: string; orderedList: string; blockquote: string; link: string; undo: string; redo: string };
  /** The text style menu's choices, by style. */
  textStyles: { paragraph: string; 'heading-1': string; 'heading-2': string; 'heading-3': string };
  /** The link tool's name when the selection is already a link. */
  editLink: string;
  /** The link popover's name when the selection is not a link yet. */
  addALink: string;
  linkAddress: string;
  /** An example address in the empty link field. */
  linkPlaceholder: string;
  removeLink: string;
  /** The link popover's button for a link that exists. */
  update: string;
  /** The link popover's button for a new link. */
  addLink: string;
  /** The text style menu button's accessible name, given the current style. */
  textStyleOf: (style: string) => string;
  /** The text style menu's accessible name. */
  textStyle: string;
  /** The toolbar's name; a label prop replaces it. */
  formatting: string;
  /** The selection bubble's name; a label prop replaces it. */
  formatSelection: string;
  /** A link address that is not a web or mail address. */
  webOrEmail: string;
  /** A link address with no domain to go to. */
  fullAddress: string;
}

/** The English words, exactly as the library wrote them before they moved here. */
export const EDITOR_MESSAGES: EditorMessages = {
  tools: {
    bold: 'Bold', italic: 'Italic', underline: 'Underline', strike: 'Strikethrough', code: 'Code', bulletList: 'Bulleted list',
    orderedList: 'Numbered list', blockquote: 'Quote', link: 'Link', undo: 'Undo', redo: 'Redo',
  },
  textStyles: { paragraph: 'Text', 'heading-1': 'Heading 1', 'heading-2': 'Heading 2', 'heading-3': 'Heading 3' },
  editLink: 'Edit link',
  addALink: 'Add a link',
  linkAddress: 'Link address',
  linkPlaceholder: 'northwind.example/handover',
  removeLink: 'Remove link',
  update: 'Update',
  addLink: 'Add link',
  textStyleOf: style => `Text style, ${style}`,
  textStyle: 'Text style',
  formatting: 'Formatting',
  formatSelection: 'Format selection',
  webOrEmail: 'Use a web or email address.',
  fullAddress: 'Enter a full address, such as northwind.example.',
};
