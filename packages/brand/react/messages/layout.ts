/** The words of split panes and the workspace layouts: LocaleProvider's
 * messages.layout. A function receives what it must place in the sentence, so
 * a translation can reorder or pluralise it. */
export interface LayoutMessages {
  /** SettingsLayout's narrow-screen picker before a section is current. */
  chooseSection: string;
  /** Workspace's default names for its rails and canvas. */
  fields: string;
  documentCanvas: string;
  inspector: string;
  /** The name of Workspace's stacked switch between its three panes. */
  paneSwitch: string;
  /** SplitPane's default name for its detail pane. */
  detail: string;
  /** SplitPane's fold button, given the list pane's label. */
  expand: (label: string) => string;
  collapse: (label: string) => string;
  /** SplitPane's narrow-screen jump to the detail, given the detail pane's label. */
  goTo: (label: string) => string;
  /** SplitPane's resize edge, given the list pane's label. */
  resize: (label: string) => string;
  /** SplitPane's narrow-screen jump back, given the list pane's label. */
  backTo: (label: string) => string;
}

/** The English words, exactly as the library wrote them before they moved here. */
export const LAYOUT_MESSAGES: LayoutMessages = {
  chooseSection: 'Choose a section',
  fields: 'Fields',
  documentCanvas: 'Document canvas',
  inspector: 'Inspector',
  paneSwitch: 'Pane',
  detail: 'Detail',
  expand: label => `Expand ${label}`,
  collapse: label => `Collapse ${label}`,
  goTo: label => `Go to ${label}`,
  resize: label => `Resize ${label}`,
  backTo: label => `Back to ${label}`,
};
