/** The words of the command palette, the shortcut sheet and Help:
 * LocaleProvider's messages.palette. A function receives what it must place in
 * the sentence, so a translation can reorder or pluralise it. */
export interface PaletteMessages {
  /** The search field's prompt when the product gives none. */
  placeholder: string;
  /** The search field's accessible name. */
  searchLabel: string;
  /** The key cap beside the search field that closes the palette. */
  escKey: string;
  /** The result list's accessible name. */
  results: string;
  searching: string;
  /** The empty line for a search that found nothing, given the search as typed. */
  noMatches: (term: string) => string;
  /** The empty line when nothing is typed and there is nothing to list. */
  nothingToShow: string;
  /** The back button inside a nested panel, given the panel's title. */
  backFrom: (title: string) => string;
  /** The footer's words beside its key caps. */
  footerMove: string;
  footerChoose: string;
  footerNewTab: string;
  footerMore: string;
  footerBack: string;
  /** The section of recently used commands. */
  recent: string;
  /** The section of the rail's pages, and the hint on the page you are on. */
  pages: string;
  currentPage: string;
  /** Extra words a page row answers to, separated by spaces. */
  pageSearch: string;
  /** The section of the other apps in this suite (the app switcher's rows). */
  apps: string;
  /** Group of the other apps' pages, offered once something is typed. */
  otherAppPages: string;
  /** Group of this app's pages that its rail does not list (settings tabs, imports, "new" pages), offered once something is typed. */
  morePages: string;
  /** Extra words an app row answers to, separated by spaces. */
  appSearch: string;
  /** The row that opens Admin's connections page, the suite's one MCP page, and its hint. */
  connectAssistant: string;
  connectAssistantHint: string;
  /** Extra words the connect row answers to, separated by spaces. */
  connectAssistantSearch: string;
  /** The section of the palette's own commands. */
  general: string;
  /** The shortcut sheet's title and the palette row that opens it. */
  keyboardShortcuts: string;
  /** Extra words the shortcuts row answers to, separated by spaces. */
  shortcutsSearch: string;
  /** The palette row and sheet row that fold the rail. */
  toggleSidebar: string;
  /** Extra words the sidebar row answers to, separated by spaces. */
  sidebarSearch: string;
  /** The row that opens the bell's panel, wherever the bell is mounted. */
  notifications: string;
  /** That row's hint, given the unread count (above zero). */
  notificationsUnread: (count: number) => string;
  /** Extra words the notifications row answers to, separated by spaces. */
  notificationsSearch: string;
  /** The row that opens the notification settings modal. */
  notificationSettings: string;
  /** Extra words the settings row answers to, separated by spaces. */
  notificationSettingsSearch: string;
  /** The row that marks every notification read, offered while some are unread. */
  markAllNotificationsRead: string;
  /** Extra words the mark-all-read row answers to, separated by spaces. */
  markAllNotificationsReadSearch: string;
  /** The palette dialog's accessible name and the sheet row that opens it. */
  commandPalette: string;
  /** The sheet's close button. */
  close: string;
  /** Between two keys pressed one after the other, and between two alternatives. */
  then: string;
  or: string;
  /** The sheet's closing note. */
  singleKeys: string;
  /** The trigger button's label when the product gives none. */
  search: string;
  /** The sheet's rows that every product shares. */
  showShortcuts: string;
  searchThisPage: string;
  /** A g-letter row, given the page's name. Help draws the page's name alone, so keep the name whole. */
  goTo: (page: string) => string;
  /** The sheet's section titles. */
  everywhere: string;
  inThePalette: string;
  /** The rows of the "In the palette" section. */
  moveThroughResults: string;
  choose: string;
  openInNewTab: string;
  moreActions: string;
  back: string;
  /** Help's trigger and its heading when the page gives none. */
  help: string;
  /** Help's heading for the "Everywhere" section. */
  shortcuts: string;
  /** Help's heading over the g-letter pages. */
  goToHeading: string;
  /** A rail row's tooltip (Rail with `goKeys`): its name and the whole chord, given the two caps ("G", "H"). */
  goChord: (page: string, first: string, second: string) => string;
  /** The hint `SuiteKeys` draws while `g` has armed "go to" (den canon v9). */
  goMode: string;
  /** Help's link to the instance's docs site, and its line when none is set. */
  readDocs: string;
  noDocs: string;
  /** Smart search (Admin's palette endpoint): the app you are in's records, listed first; every other app's; and the group of actions. */
  inThisApp: string;
  inEveryApp: string;
  actionsGroup: string;
  /** The one row a signed-out person gets, and its hint. */
  signInRow: string;
  signInHint: string;
  /** Quiet one-line notices, one per kind of failure. */
  noticeNoAccess: string;
  noticeRateLimited: string;
  noticeUnavailable: string;
  noticeNetwork: string;
  /** Some apps did not answer, given their names. */
  noticeFailedApps: (names: string) => string;
  /** The line for a source that failed, when the source names no `failed` line of its own. The reason follows it. */
  sourceFailed: string;
  /** The chip on a write action, and on one that cannot be undone. */
  effectWrite: string;
  effectDestructive: string;
  /** An action's form. */
  formRun: string;
  formRunning: string;
  formNoInput: string;
  formJsonLabel: string;
  formJsonHint: string;
  formListHint: string;
  formNotSet: string;
  formYes: string;
  formNo: string;
  formRequired: (label: string) => string;
  formNumber: (label: string) => string;
  formInteger: (label: string) => string;
  formJson: string;
  formConfirmTitle: string;
  formConfirm: string;
  formCancel: string;
  formResult: string;
  formToolError: string;
  /** Ask Codefox (Codefox's own Culpeo agent, in its chat frame): its row and hint, the view's title and note, the
   * frame's accessible name, the line while it connects, the line and hint when it cannot open here, and the two ways on. */
  askGroup: string;
  askRow: (query: string) => string;
  askRowHint: string;
  /** Extra words the ask row answers to, separated by spaces. */
  askSearch: string;
  askTitle: string;
  askSubtitle: string;
  askFrameTitle: string;
  askConnecting: string;
  askUnavailable: string;
  askUnavailableHint: string;
  askOpenPage: string;
  askRetry: string;
  /** The footer's words beside Tab and Esc. */
  footerAsk: string;
  footerList: string;
}

/** The English words, exactly as the library wrote them before they moved here. */
export const PALETTE_MESSAGES: PaletteMessages = {
  placeholder: 'Search or run a command…',
  searchLabel: 'Search pages and actions',
  escKey: 'esc',
  results: 'Results',
  searching: 'Searching…',
  noMatches: term => `Nothing matches “${term}”.`,
  nothingToShow: 'Nothing to show here.',
  backFrom: title => `Back from ${title}`,
  footerMove: 'move',
  footerChoose: 'choose',
  footerNewTab: 'new tab',
  footerMore: 'more',
  footerBack: 'back',
  recent: 'Recent',
  pages: 'Pages',
  currentPage: 'Current page',
  pageSearch: 'go to page navigate open',
  apps: 'Apps',
  otherAppPages: 'Pages in other apps',
  morePages: 'More pages in this app',
  appSearch: 'app product switch open go',
  connectAssistant: 'Connect your assistant',
  connectAssistantHint: 'One connection for every app',
  connectAssistantSearch: 'claude codefox ai assistant connector agent chatgpt cursor codex api connections disconnect',
  general: 'General',
  keyboardShortcuts: 'Keyboard shortcuts',
  shortcutsSearch: 'help keys hotkeys cheat sheet',
  toggleSidebar: 'Collapse or expand the sidebar',
  sidebarSearch: 'toggle rail navigation hide show',
  notifications: 'Notifications',
  notificationsUnread: count => `${count} unread`,
  notificationsSearch: 'bell inbox alerts unread activity mentions news',
  notificationSettings: 'Notification settings',
  notificationSettingsSearch: 'bell inbox alerts email desktop digest mute pause preferences notify',
  markAllNotificationsRead: 'Mark all notifications as read',
  markAllNotificationsReadSearch: 'bell inbox alerts clear unread dismiss caught up',
  commandPalette: 'Command palette',
  close: 'Close',
  then: 'then',
  or: 'or',
  singleKeys: 'Single keys work anywhere except while you are typing.',
  search: 'Search…',
  showShortcuts: 'Show shortcuts',
  searchThisPage: 'Search this page',
  goTo: page => `Go to ${page}`,
  everywhere: 'Everywhere',
  inThePalette: 'In the palette',
  moveThroughResults: 'Move through results',
  choose: 'Choose',
  openInNewTab: 'Open in a new tab',
  moreActions: 'More actions for the highlighted row',
  back: 'Back',
  help: 'Help',
  shortcuts: 'Shortcuts',
  goToHeading: 'Go to',
  goChord: (page, first, second) => `${page} (${first} then ${second})`,
  goMode: 'Go to…',
  readDocs: 'Read the docs',
  noDocs: 'No docs site is set for this instance. Whoever runs it can add one.',
  inThisApp: 'In this app',
  inEveryApp: 'In other apps',
  actionsGroup: 'Actions',
  signInRow: 'Sign in to Codefox to search every app',
  signInHint: 'Opens Foxden Admin',
  noticeNoAccess: 'Your account has no access to Codefox search.',
  noticeRateLimited: 'Too many searches. Try again in a moment.',
  noticeUnavailable: 'Codefox search is not available right now.',
  noticeNetwork: 'Your other apps could not be reached just now. This app is searched above.',
  noticeFailedApps: names => `${names} did not answer.`,
  sourceFailed: 'Some results could not be loaded.',
  effectWrite: 'Changes data',
  effectDestructive: 'Destructive',
  formRun: 'Run',
  formRunning: 'Running…',
  formNoInput: 'This action needs nothing from you.',
  formJsonLabel: 'Arguments (JSON)',
  formJsonHint: 'A JSON object, for example {"id": "…"}',
  formListHint: 'Separate with commas',
  formNotSet: 'Not set',
  formYes: 'Yes',
  formNo: 'No',
  formRequired: label => `${label} is required.`,
  formNumber: label => `${label} must be a number.`,
  formInteger: label => `${label} must be a whole number.`,
  formJson: 'Arguments must be a JSON object with every required field.',
  formConfirmTitle: 'This changes data. Run it?',
  formConfirm: 'Confirm and run',
  formCancel: 'Cancel',
  formResult: 'Result',
  formToolError: 'The action reported an error.',
  askGroup: 'Ask Codefox',
  askRow: query => `Ask Codefox: ${query}`,
  askRowHint: 'Codefox’s assistant answers questions about the suite',
  askSearch: 'ask codefox ai assistant agent question help support how',
  askTitle: 'Ask Codefox',
  askSubtitle: 'Answered by Codefox’s AI assistant, with the team behind it',
  askFrameTitle: 'Chat with Codefox’s assistant',
  askConnecting: 'Connecting to Codefox’s assistant…',
  askUnavailable: 'Codefox’s assistant can’t open here.',
  askUnavailableHint: 'Open the chat in a new tab instead, or try again.',
  askOpenPage: 'Open in a new tab',
  askRetry: 'Try again',
  footerAsk: 'ask',
  footerList: 'list',
};
