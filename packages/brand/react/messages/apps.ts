/** The words of the parts that show another app of the suite (`OtherApp.tsx`): LocaleProvider's messages.apps. Each
 * receives the app's name as the menu says it ("Customers"), so a translation can place it in the sentence. */
export interface AppsMessages {
  /** Read after a record's name or an action's label, by a screen reader only, for what the logo says to the eye. */
  inApp: (place: string) => string;
  /** The tooltip of a record that opens. */
  openIn: (place: string) => string;
  /** The press on the toast that says something was made there. */
  open: string;
  /** Where something came from, when the caller has no better words ("From a call"). */
  from: (place: string) => string;
  /** While the other app is being asked. */
  asking: (place: string) => string;
  /** The other app did not answer in time. */
  silent: (place: string) => string;
  /** This person may not open the other app, or what is in it. */
  denied: (place: string) => string;
}

export const APPS_MESSAGES: AppsMessages = {
  inApp: place => `in ${place}`,
  openIn: place => `Open in ${place}`,
  open: 'Open',
  from: place => `From ${place}`,
  asking: place => `Asking ${place}…`,
  silent: place => `${place} did not answer just now.`,
  denied: place => `You do not have access to this in ${place}.`,
};
