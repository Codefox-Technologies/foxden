/** The words of the workspace layouts: LocaleProvider's
 * messages.layout. A function receives what it must place in the sentence, so
 * a translation can reorder or pluralise it. */
export interface LayoutMessages {
  /** SettingsLayout's narrow-screen picker before a section is current. */
  chooseSection: string;
  /** SettingsMenu: said after a row's name when it leads to Foxden Admin. */
  inAdmin: string;
  /** Workspace's default names for its rails and canvas. */
  fields: string;
  documentCanvas: string;
  inspector: string;
  /** The name of Workspace's stacked switch between its three panes. */
  paneSwitch: string;
}

export const LAYOUT_MESSAGES: LayoutMessages = {
  chooseSection: 'Choose a section',
  inAdmin: ', in Foxden Admin',
  fields: 'Fields',
  documentCanvas: 'Document canvas',
  inspector: 'Inspector',
  paneSwitch: 'Pane',
};
