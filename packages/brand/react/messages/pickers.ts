/** The words of Combobox, SearchSelect, TagInput and Builder: LocaleProvider's
 * messages.pickers. A function receives what it must place in the sentence, so
 * a translation can reorder or pluralise it. */
export interface PickersMessages {
  /** A typed value offered as a custom choice, given the text as typed. */
  useValue: (text: string) => string;
  /** A choosing list with nothing matching, unless the caller says otherwise. */
  noMatches: string;
  findingOptions: string;
  loadFailed: string;
  retry: string;
  /** What an open choosing field announces, given how many options it shows. */
  optionsAvailable: (count: number) => string;
  /** A choosing field's clear button when it is named by a Field's label. */
  clear: string;
  /** A choosing field's clear button, given its own label. */
  clearValue: (label: string) => string;
  /** A required Combobox's refusal while it holds no value. */
  chooseOption: string;
  /** SearchSelect's search box. */
  searchPlaceholder: string;
  searchOptions: string;
  /** SearchSelect's list when it has no accessible name of its own. */
  options: string;
  /** SearchSelect's list when a search finds nothing, given the search as typed. */
  nothingMatches: (query: string) => string;
  /** SearchSelect's list when the select has no options. */
  noOptions: string;
  /** A required TagInput's refusal while it holds no value. */
  chooseAtLeastOne: string;
  /** A token's remove button, given the token's label. */
  removeValue: (label: string) => string;
  /** TagInput's line once it holds its maximum, given the maximum. */
  maxSelected: (max: number) => string;
  /** OptionList's line when it has no items. */
  noOptionsAvailable: string;
  /** Picker's line under a list cut at its window, given how many more match. */
  moreOptions: (count: number) => string;
}

/** The English words, exactly as the library wrote them before they moved here. */
export const PICKERS_MESSAGES: PickersMessages = {
  useValue: text => `Use '${text}'`,
  noMatches: 'No matches found.',
  findingOptions: 'Finding options…',
  loadFailed: 'Could not load options.',
  retry: 'Retry',
  optionsAvailable: count => `${count} ${count === 1 ? 'option' : 'options'} available.`,
  clear: 'Clear',
  clearValue: label => `Clear ${label}`,
  chooseOption: 'Choose an option.',
  searchPlaceholder: 'Search…',
  searchOptions: 'Search options',
  options: 'Options',
  nothingMatches: query => `Nothing matches “${query}”`,
  noOptions: 'No options',
  chooseAtLeastOne: 'Choose at least one value.',
  removeValue: label => `Remove ${label}`,
  maxSelected: max => `${max} selected, the maximum allowed.`,
  noOptionsAvailable: 'No options available.',
  moreOptions: count => `${count} more, keep typing to narrow`,
};
