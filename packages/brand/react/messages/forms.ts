/** The words of inputs, fields, the PIN input, sliders, colour and inline
 * edits: LocaleProvider's messages.forms. A function receives what it must
 * place in the sentence, so a translation can reorder or pluralise it. */
export interface FormsMessages {
  /** An Input's clear button. */
  clear: string;
  /** A SearchInput's clear button. */
  clearSearch: string;
  showPassword: string;
  /** A NumberInput's stepper buttons. */
  decreaseValue: string;
  increaseValue: string;
  /** A Textarea's live count with no limit, given the number of characters. */
  characterCount: (count: number) => string;
  /** A Textarea's live count against its limit, given both numbers. */
  characterLimit: (count: number, limit: number) => string;
  /** Read after the count against a limit, by a screen reader only. */
  charactersAfterLimit: string;
  /** An email Input's refusal of anything that is not a plain address (one @, a dotted domain). */
  emailFormat: string;
  /** A NumberInput's refusal of anything that is not a number. */
  numberFormat: string;
  /** A NumberInput's refusal below its minimum, given the minimum as written in the field. */
  numberAtLeast: (min: string) => string;
  /** A NumberInput's refusal above its maximum, given the maximum as written in the field. */
  numberAtMost: (max: string) => string;
  /** After a Field's label when the field is optional. */
  optional: string;
  /** ColourPicker's refusal of a draft that is not a hex colour. */
  hexColour: string;
  /** ColourPicker's browser colour chooser, given the picker's label. */
  customColour: (label: string) => string;
  /** RangeSlider's default names for its two handles. */
  sliderMinimum: string;
  sliderMaximum: string;
  /** A RangeSlider handle's accessible name, given the slider's label and the handle's own. */
  sliderHandle: (label: string, handle: string) => string;
  /** A RangeSlider's readout, given both values already formatted. */
  sliderRange: (from: string, to: string) => string;
  /** PinInput's group name when no Field labels it. */
  verificationCode: string;
  /** PinInput's refusal of an incomplete code, given how many digits it has. */
  pinIncomplete: (length: number) => string;
  /** One PIN box's accessible name, given its position from 1 and the code's length. */
  pinDigit: (position: number, length: number) => string;
  /** InlineEdit's prompt when it holds no value. */
  addValue: string;
  /** InlineEdit's refusal when a save throws without a message. */
  saveFailed: string;
  /** InlineEdit's read view as a button, given the field's label. */
  editValue: (label: string) => string;
  /** InlineEdit's icon actions in a table cell, given the field's label. */
  saveValue: (label: string) => string;
  cancelEditing: (label: string) => string;
  save: string;
  cancel: string;
  /** The save button's busy label. */
  saving: string;
  /** InlineEdit's status while it saves, given the field's label. */
  savingValue: (label: string) => string;
  /** InlineEdit's refusal of a number it cannot read. */
  completeNumber: string;
}

/** The English words, exactly as the library wrote them before they moved here. */
export const FORMS_MESSAGES: FormsMessages = {
  clear: 'Clear',
  clearSearch: 'Clear search',
  showPassword: 'Show password',
  decreaseValue: 'Decrease value',
  increaseValue: 'Increase value',
  characterCount: count => `${count} ${count === 1 ? 'character' : 'characters'}`,
  characterLimit: (count, limit) => `${count} / ${limit}`,
  charactersAfterLimit: ' characters',
  emailFormat: 'Enter an email address, like name@example.com.',
  numberFormat: 'Enter a number using a full stop for decimals.',
  numberAtLeast: min => `Enter a number greater than or equal to ${min}.`,
  numberAtMost: max => `Enter a number less than or equal to ${max}.`,
  optional: 'Optional',
  hexColour: 'Use a six-digit hex colour, like #3A6EA5',
  customColour: label => `${label}: choose a custom colour`,
  sliderMinimum: 'Minimum',
  sliderMaximum: 'Maximum',
  sliderHandle: (label, handle) => `${label}: ${handle}`,
  sliderRange: (from, to) => `${from} to ${to}`,
  verificationCode: 'Verification code',
  pinIncomplete: length => length === 1 ? 'Enter the digit.' : `Enter all ${length} digits.`,
  pinDigit: (position, length) => `Digit ${position} of ${length}`,
  addValue: 'Add a value',
  saveFailed: 'Could not save. Try again.',
  editValue: label => `Edit ${label}`,
  saveValue: label => `Save ${label}`,
  cancelEditing: label => `Cancel editing ${label}`,
  save: 'Save',
  cancel: 'Cancel',
  saving: 'Saving',
  savingValue: label => `Saving ${label}`,
  completeNumber: 'Enter a complete number.',
};
