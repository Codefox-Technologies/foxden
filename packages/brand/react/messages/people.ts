/** The words of avatars and people: LocaleProvider's messages.people. A
 * function receives what it must place in the sentence, so a translation can
 * reorder or pluralise it. */
export interface PeopleMessages {
  /** An attendee's response, by Avatar's responseStatus. */
  responses: Record<'needsAction' | 'declined' | 'tentative' | 'accepted', string>;
  /** A member's tier, by Avatar's tier. */
  tiers: Record<'member' | 'invited' | 'external', string>;
  /** A signer's state, by Avatar's status. */
  signing: Record<'signed' | 'viewed' | 'declined' | 'waiting', string>;
  /** Joins a name and its states into one accessible name, and the names of a stack. */
  separator: string;
  /** Person's name when nobody is assigned. */
  unassigned: string;
  /** Person's mark for the viewer. */
  you: string;
}

/** The English words, exactly as the library wrote them before they moved here. */
export const PEOPLE_MESSAGES: PeopleMessages = {
  responses: { needsAction: 'Awaiting response', declined: 'Declined', tentative: 'Tentative', accepted: 'Accepted' },
  tiers: { member: 'Member', invited: 'Invited', external: 'External' },
  signing: { signed: 'Signed', viewed: 'Viewed', declined: 'Declined', waiting: 'Waiting' },
  separator: ', ',
  unassigned: 'Unassigned',
  you: 'You',
};
