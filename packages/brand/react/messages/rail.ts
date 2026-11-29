/** The words of the rail, its resize edge, the app switcher and rail search:
 * LocaleProvider's messages.rail. A function receives what it must place in
 * the sentence, so a translation can reorder or pluralise it. */
export interface RailMessages {
  /** The group the rail draws for pinned rows. */
  pinned: string;
  /** Where a pin goes: the top of the rail, the top of a named group, or of a group with no name. */
  pinTop: string;
  pinTopOf: (group: string) => string;
  thisGroup: string;
  /** A pin button's accessible name, given the row and where it goes (pinTop or pinTopOf). */
  pin: (item: string, target: string) => string;
  /** A pin button's tooltip, given where it goes. */
  pinTitle: (target: string) => string;
  unpin: (item: string) => string;
  unpinTitle: string;
  /** The dot on a folded group that holds the current page. */
  currentInside: string;
  /** The account block's button, unless the product names it. */
  signOut: string;
  skipToContent: string;
  expand: string;
  collapse: string;
  /** A control's tooltip with its key: "Collapse navigation ( [ )". */
  withKey: (label: string, key: string) => string;
  resize: string;
  /** The tooltip on every pane's drag edge. */
  resizeHint: string;
  openNavigation: string;
  closeNavigation: string;
  /** The app switcher's button, its menu, and the current product's chip. */
  suite: string;
  switchApp: string;
  youAreHere: string;
  /** Rail search's name and placeholder, unless the product names it. */
  search: string;
  openPalette: string;
  /** A capped group of things' last row (canon 4.2), given the organisation's plural and the total, already formatted. */
  allThings: (plural: string, count: string) => string;
  /** ThemeMenu: its button, given the current choice's name, its menu, and the three choices. */
  theme: (choice: string) => string;
  appearance: string;
  themeSystem: string;
  themeLight: string;
  themeDark: string;
}

/** The English words, exactly as the library wrote them before they moved here. */
export const RAIL_MESSAGES: RailMessages = {
  pinned: 'Pinned',
  pinTop: 'the top',
  pinTopOf: group => `the top of ${group}`,
  thisGroup: 'this group',
  pin: (item, target) => `Pin ${item} to ${target}`,
  pinTitle: target => `Pin to ${target}`,
  unpin: item => `Unpin ${item}`,
  unpinTitle: 'Unpin',
  currentInside: 'The page you are on is in here',
  signOut: 'Sign out',
  skipToContent: 'Skip to content',
  expand: 'Expand navigation',
  collapse: 'Collapse navigation',
  withKey: (label, key) => `${label} ( ${key} )`,
  resize: 'Resize navigation',
  resizeHint: 'Drag to resize, double-click to reset',
  openNavigation: 'Open navigation',
  closeNavigation: 'Close navigation',
  suite: 'Suite',
  switchApp: 'Switch app',
  youAreHere: 'You’re here',
  search: 'Search',
  openPalette: 'Open command palette',
  allThings: (plural, count) => `All ${plural} · ${count}`,
  theme: choice => `Theme: ${choice}`,
  appearance: 'Appearance',
  themeSystem: 'System',
  themeLight: 'Light',
  themeDark: 'Dark',
};
