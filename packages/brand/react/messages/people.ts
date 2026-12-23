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
  /** PeoplePlaces' count against its goal, both numbers formatted. */
  ofGoal: (count: string, goal: string) => string;
  /** PeoplePlaces' count without a goal, given raw (for a plural) and formatted. */
  peopleCount: (count: number, formatted: string) => string;
  /** The places still free, given raw (for a plural) and formatted. */
  placesFree: (count: number, formatted: string) => string;
  /** The goal is met exactly. */
  noPlacesFree: string;
  /** More people than the goal, given how many over, raw and formatted. */
  overGoal: (count: number, formatted: string) => string;
  /** People counted but not named in the row, given how many, formatted. */
  morePeople: (formatted: string) => string;
}

export const PEOPLE_MESSAGES: PeopleMessages = {
  responses: { needsAction: 'Awaiting response', declined: 'Declined', tentative: 'Tentative', accepted: 'Accepted' },
  tiers: { member: 'Member', invited: 'Invited', external: 'External' },
  signing: { signed: 'Signed', viewed: 'Viewed', declined: 'Declined', waiting: 'Waiting' },
  separator: ', ',
  unassigned: 'Unassigned',
  you: 'You',
  ofGoal: (count, goal) => `${count} of ${goal}`,
  peopleCount: (count, formatted) => count === 0 ? 'Nobody yet' : `${formatted} ${count === 1 ? 'person' : 'people'}`,
  placesFree: (_count, formatted) => `${formatted} free`,
  noPlacesFree: 'Full',
  overGoal: (_count, formatted) => `${formatted} over`,
  morePeople: formatted => `${formatted} more`,
};
