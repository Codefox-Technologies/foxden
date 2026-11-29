/** The words of pagination, steps, contents, the page frame, breadcrumbs, links
 * and view switchers: LocaleProvider's messages.navigation. A function
 * receives what it must place in the sentence, so a translation can reorder or
 * pluralise it. */
export interface NavigationMessages {
  /** Pagination's landmark name when it is given none. */
  pagination: string;
  /** Pagination's range, given the first and last positions and the total, each already formatted; the total is absent when it is unknown. */
  range: (from: string, to: string, total?: string) => string;
  previous: string;
  next: string;
  /** What Steps says after each step's name, by a screen reader only. */
  stepDone: string;
  stepError: string;
  stepUpcoming: string;
  stepCurrent: string;
  /** AnchorNav's landmark name and visible title when it is given none. */
  onThisPage: string;
  /** TopBar's narrow-screen navigation. */
  page: string;
  /** TopBar's back link, given the parent page's name. */
  backTo: (label: string) => string;
  /** TopBar's back link when the parent's name is not text. */
  backToParent: string;
  /** SyncState's words, the saved one given the time when there is one. */
  saved: (time?: string) => string;
  saving: string;
  live: string;
  notSaved: string;
  /** A fact with no value. */
  notSet: string;
  /** Read before a key fact's value, by a screen reader only, when it is marked. */
  needsAction: string;
  needsAttention: string;
  /** Breadcrumbs' landmark name when it is given none. */
  breadcrumb: string;
  /** The breadcrumb overflow menu's button and the menu itself. */
  showHiddenAncestors: string;
  hiddenAncestors: string;
  /** Read after a link that opens a new tab, by a screen reader only. */
  opensInNewTab: string;
  /** SplitButton's menu when it is given no name, given the main action's label. */
  moreOptions: (label: string) => string;
  /** ViewSwitcher's group name when it is given none. */
  view: string;
}

/** The English words, exactly as the library wrote them before they moved here. */
export const NAVIGATION_MESSAGES: NavigationMessages = {
  pagination: 'Pagination',
  range: (from, to, total) => `${from} to ${to}${total === undefined ? '' : ` of ${total}`}`,
  previous: 'Previous',
  next: 'Next',
  stepDone: 'Complete',
  stepError: 'Error',
  stepUpcoming: 'Upcoming',
  stepCurrent: 'Current step',
  onThisPage: 'On this page',
  page: 'Page',
  backTo: label => `Back to ${label}`,
  backToParent: 'Back to parent page',
  saved: time => `Saved${time ? ` ${time}` : ''}`,
  saving: 'Saving',
  live: 'Live',
  notSaved: 'Not saved',
  notSet: 'Not set',
  needsAction: 'Needs action: ',
  needsAttention: 'Needs attention: ',
  breadcrumb: 'Breadcrumb',
  showHiddenAncestors: 'Show hidden ancestors',
  hiddenAncestors: 'Hidden ancestors',
  opensInNewTab: ' (opens in a new tab)',
  moreOptions: label => `More ${label.toLowerCase()} options`,
  view: 'View',
};
