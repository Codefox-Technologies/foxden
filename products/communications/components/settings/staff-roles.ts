/**
 * A demotion can leave somebody with no access at all: an administrator saw every inbox and a member sees
 * only granted ones.
 * Its own module because the component imports `next/link`, which does not load in the node test environment.
 */
export function strandedNotice(updated: { name: string; role: "admin" | "member"; inboxIds: string[] }): string {
  return updated.role === "member" && updated.inboxIds.length === 0
    ? `${updated.name} can now use Culpeo but sees no inbox yet. Tick the inboxes they should see.`
    : "";
}

/** What Culpeo's People page is called while Codefox Admin manages people: the one choice that stays Culpeo's. */
export const INBOXES_PAGE = "Inboxes";

/** What the People page draws: the whole roster, or, while Codefox Admin manages people, the inbox grants alone. */
export interface StaffScreen {
  title: string;
  /** Each person's level and status, with filters by both, and the form that adds a person. */
  roster: boolean;
  /** Enable and Disable on each row. */
  switchOff: boolean;
}

export function staffScreen(peopleInAdmin: boolean, statusInAdmin: boolean): StaffScreen {
  return peopleInAdmin
    ? { title: INBOXES_PAGE, roster: false, switchOff: !statusInAdmin }
    : { title: "People", roster: true, switchOff: true };
}
