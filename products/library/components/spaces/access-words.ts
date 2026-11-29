import type { Visibility } from "@codefox/shared/access";

/**
 * Who can open a space, said of the space: its rung on the suite's ladder
 * read with what a space adds, its members (§5d). An `org` space is read by every member of the
 * organisation, an `admins` space by its admins, a `private` one by nobody through the ladder; the
 * space's own members open it whatever the rung. The picker keeps the ladder's own words
 * (`VISIBILITY_COPY`); these are the sentence a space's page and settings say about where it stands.
 * What the viewer may do there is said apart, and only when it is less than editing, so neither can
 * be read as the other.
 */
export const WHO_CAN_OPEN: Readonly<Record<Visibility, string>> = {
  org: "Everyone in the organisation can open this space.",
  admins: "Only managers and this space's members can open it.",
  private: "Only this space's members can open it.",
};
