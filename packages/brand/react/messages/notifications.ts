/** The words of the bell's notification panel: LocaleProvider's
 * messages.notifications. A function receives what it must place in the
 * sentence, so a translation can reorder or pluralise it. */
export interface NotificationsMessages {
  /** The panel's heading. */
  title: string;
  /** The error toast's title when marking rows read did not reach the server. */
  markReadFailed: string;
  /** The error toast's title when clearing rows did not reach the server. */
  clearFailed: string;
  /** Beside the heading, given the unread count. */
  newCount: (count: number) => string;
  /** Mark all read's accessible name, tooltip and (on a phone) its visible label. */
  markAllRead: string;
  /** Announced politely when Mark all read ran from the command palette, where the panel is not open to show it. */
  allMarkedRead: string;
  /** Clear all's second press, given how many it will clear: says plainly what the press does. */
  clearCount: (count: number) => string;
  /** Clear all's tooltip. */
  clearAll: string;
  /** Clear all's accessible name. */
  clearAllLabel: string;
  /** The tab list's accessible name. */
  views: string;
  /** The All tab. */
  all: string;
  /** The Unread tab. */
  unread: string;
  /** Spoken beside an unread row's dot. */
  unreadMark: string;
  /** The loading rows' accessible name. */
  loading: string;
  loadFailed: string;
  tryAgain: string;
  /** The empty panel once nothing is left to read. */
  caughtUp: string;
  /** An empty tab, given the tab's name. */
  nothingIn: (view: string) => string;
  /** The link from an empty tab back to All. */
  showEverything: string;
  /** The button under the last row, when older notices are there to read. */
  showOlder: string;
  /** Day headings, by notification-feed's DayBucket. */
  days: Record<'Today' | 'Yesterday' | 'This week' | 'Earlier', string>;
  /** A row's read control's tooltip. */
  markRead: string;
  /** A row's read control's accessible name, given the row's plain text. */
  markReadLabel: (title: string) => string;
  /** A row's clear control's tooltip. */
  clear: string;
  /** A row's clear control's accessible name, given the row's plain text. */
  clearLabel: (title: string) => string;
  /** A row's time under Today, inside the first minute. */
  justNow: string;
  /** A row's time under Today, given whole minutes. */
  minutesAgo: (minutes: number) => string;
  /** A row's time under Today, given whole hours. */
  hoursAgo: (hours: number) => string;
  /** The bell's accessible name, given the unread count (which may be zero). */
  bell: (unread: number) => string;
  /** The header button that opens the Email view, and that view's heading. */
  emailSettings: string;
  /** The settings buttons' name and the settings modal's heading. */
  settings: string;
  /** Under the modal's heading. */
  settingsIntro: string;
  /** Under the modal's heading where nothing is mailed (no email on this server, or only the Desktop row). */
  settingsIntroNoEmail: string;
  /** The modal's corner close button. */
  close: string;
  /** The modal's closing button. */
  done: string;
  /** Beside Done: changes need no Save. */
  savesAsYouGo: string;
  /** The topics column's heading. */
  topic: string;
  /** The in-app column's heading. */
  inApp: string;
  /** A topic's in-app switch, given the topic's label. */
  inAppFor: (topic: string) => string;
  /** The email column's heading. */
  email: string;
  /** The digest's schedule: its label, and the line under it. */
  digest: string;
  digestHint: string;
  /** The desktop row's label, and the line under it while it can be turned on. */
  desktopTitle: string;
  desktopHint: string;
  /** The desktop row's line once the browser has refused and only its own menu can undo that. */
  desktopBlocked: string;
  /** The desktop row's line where the browser cannot show notifications at all. */
  desktopUnsupported: string;
  /** Each choice's words, by `EmailWhen`. */
  emailWhen: Record<'now' | 'digest' | 'off', string>;
  /** A topic's choice group's accessible name, given the topic's label. */
  emailFor: (topic: string) => string;
  /** Beside a topic still on a default rather than the person's own choice. */
  emailDefault: string;
  /** Under the topics while any carries the Default tag: what the tag means, in plain words. */
  emailDefaultHint: string;
  /** The summary line, given how many topics are mailed (at once or in the digest) of how many. */
  emailSummary: (on: number, total: number) => string;
  /** Every topic is off: said as a state, not as a pause somebody pressed (the pause button is greyed then). */
  emailAllPaused: string;
  /** The footer action that turns every topic off. */
  emailPauseAll: string;
  /** The modal's link to what it does not hold (a digest's hour and time zone, what you watch). */
  emailAllSettings: string;
  /** This instance cannot send mail, so the modal offers no email column. */
  emailMailOff: string;
  /** While a change is on its way. */
  emailSaving: string;
  /** Once the server has the change. */
  emailSaved: string;
  /** The choices could not be read or saved. */
  emailFailed: string;
  /** The loading rows' accessible name. */
  emailLoading: string;
}

/** The English words, exactly as the library wrote them before they moved here. */
export const NOTIFICATIONS_MESSAGES: NotificationsMessages = {
  title: 'Notifications',
  markReadFailed: 'Could not mark as read',
  clearFailed: 'Could not clear notifications',
  newCount: count => `${count} new`,
  markAllRead: 'Mark all as read',
  allMarkedRead: 'All notifications marked as read',
  clearCount: count => (count === 1 ? 'Clear this notification?' : `Clear all ${count} notifications?`),
  clearAll: 'Clear all',
  clearAllLabel: 'Clear all notifications',
  views: 'Show',
  all: 'All',
  unread: 'Unread',
  unreadMark: 'Unread',
  loading: 'Loading notifications',
  loadFailed: 'Couldn’t load your notifications',
  tryAgain: 'Try again',
  caughtUp: 'You’re all caught up',
  nothingIn: view => `Nothing in ${view}`,
  showEverything: 'Show everything',
  showOlder: 'Show older',
  days: { Today: 'Today', Yesterday: 'Yesterday', 'This week': 'This week', Earlier: 'Earlier' },
  markRead: 'Mark as read',
  markReadLabel: title => `Mark as read: ${title}`,
  clear: 'Clear',
  clearLabel: title => `Clear: ${title}`,
  justNow: 'Just now',
  minutesAgo: minutes => `${minutes}m ago`,
  hoursAgo: hours => `${hours}h ago`,
  bell: unread => unread > 0 ? `Notifications, ${unread} unread` : 'Notifications',
  emailSettings: 'Email notifications',
  settings: 'Notification settings',
  settingsIntro: 'Choose what reaches you, here and by email. Every app in the suite asks the same way.',
  settingsIntroNoEmail: 'Choose what reaches you. Every app in the suite asks the same way.',
  close: 'Close',
  done: 'Done',
  savesAsYouGo: 'Changes save as you make them.',
  topic: 'Notify me about',
  inApp: 'In app',
  inAppFor: topic => `In app: ${topic}`,
  email: 'Email',
  digest: 'Email digest',
  digestHint: 'One email with everything you chose to get in the digest.',
  desktopTitle: 'Desktop notifications',
  desktopHint: 'Your browser shows each one as it arrives while this app is open in a background tab.',
  desktopBlocked: 'Blocked in this browser. Allow notifications for this site in your browser\u2019s site settings, then turn it on again.',
  desktopUnsupported: 'This browser cannot show desktop notifications.',
  emailWhen: { now: 'At once', digest: 'Digest', off: 'Off' },
  emailFor: topic => `Email for ${topic}`,
  emailDefault: 'Default',
  emailDefaultHint: 'Default means you haven\u2019t chosen yet, so the setting your organisation or the app starts with applies.',
  emailSummary: (on, total) => `${on} of ${total} by email`,
  emailAllPaused: 'No email: every topic is off',
  emailPauseAll: 'Pause all email',
  emailAllSettings: 'Digest time and more',
  emailMailOff: 'These notifications are not sent by email here, so only in-app and desktop choices are shown.',
  emailSaving: 'Saving',
  emailSaved: 'Saved',
  emailFailed: 'Couldn’t save your email choices. Try again.',
  emailLoading: 'Loading your email choices',
};
