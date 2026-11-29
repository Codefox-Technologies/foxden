/** The words of FilterMenu, FilterPicker and Segmented: LocaleProvider's
 * messages.filter. A function receives what it must place in the sentence, so
 * a translation can reorder or pluralise it. A facet's label reaches each
 * function as the product wrote it ("Owner"); English lowercases it. */
export interface FilterMessages {
  /** The row and chip that clear a facet when it names none of its own ("Any owner"). */
  anyOption: (facet: string) => string;
  /** A narrowed picker's accessible name: its facet and the chosen value. */
  selected: (facet: string, value: string) => string;
  /** The search box over a facet's options. */
  find: (facet: string) => string;
  /** No option matches what was typed in the search box. */
  noMatches: (facet: string, query: string) => string;
  /** FilterMenu's one search box when it reaches more than one facet. */
  findAll: string;
  /** The group of toggles that choose which facets that search reaches. */
  searchIn: string;
  /** Nothing in reach matches what was typed in FilterMenu's search. */
  nothingMatches: (query: string) => string;
  /** The × that clears one facet. */
  clear: (facet: string) => string;
  /** A typed range's two boxes, and a typed text facet's one. */
  from: string;
  to: string;
  contains: string;
  apply: string;
  /** A typed box's accessible name, given its facet and the box's own label. */
  entryField: (facet: string, box: string) => string;
  /** A money facet's currency choice. */
  currency: (facet: string) => string;
  /** FilterMenu's button, unless the product names it. */
  filter: string;
  /** Clears every facet at once, unless the product names it. */
  clearAll: string;
  /** The menu button's accessible name while some facets narrow the list. It
   * starts with what the button shows, its label and then the count, so a
   * person who says what they see ("Filter 2") reaches it (WCAG 2.5.3). */
  activeCount: (label: string, count: number) => string;
  /** A multiple facet holding more than two choices: the first, and how many others. */
  andMore: (first: string, others: number) => string;
  /** A multiple facet holding one or two choices. */
  list: (labels: readonly string[]) => string;
}

/** The English words, exactly as the library wrote them before they moved here. */
export const FILTER_MESSAGES: FilterMessages = {
  anyOption: facet => `Any ${facet.toLowerCase()}`,
  selected: (facet, value) => `${facet}: ${value}`,
  find: facet => `Find ${facet.toLowerCase()}`,
  noMatches: (facet, query) => `No ${facet.toLowerCase()} matches “${query}”`,
  findAll: 'Find',
  searchIn: 'Search in',
  nothingMatches: query => `Nothing matches “${query}”`,
  clear: facet => `Clear ${facet.toLowerCase()}`,
  from: 'From',
  to: 'To',
  contains: 'Contains',
  apply: 'Apply',
  entryField: (facet, box) => `${facet}: ${box.toLowerCase()}`,
  currency: facet => `${facet}: currency`,
  filter: 'Filter',
  clearAll: 'Clear all',
  activeCount: (label, count) => `${label} ${count} active`,
  andMore: (first, others) => `${first} and ${others} more`,
  list: labels => labels.join(', '),
};
