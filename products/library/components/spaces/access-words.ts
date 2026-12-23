import type { Visibility } from "@codefox/shared/access";

/**
 * Who can open a space by its rung: `org` every member of the organisation, `admins` its admins, `private`
 * nobody through the rung. The space's own members open it whatever the rung. What the viewer may do there
 * is said apart, and only when it is less than editing.
 */
export const WHO_CAN_OPEN: Readonly<Record<Visibility, string>> = {
  org: "Everyone in the organisation can open this space.",
  admins: "Only managers and this space's members can open it.",
  private: "Only this space's members can open it.",
};
