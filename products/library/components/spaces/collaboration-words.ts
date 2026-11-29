import type { CollaborationFrom, ReviewAsks } from "@/lib/db/schema";
import type { SpaceCollaboration } from "@/lib/spaces/collaboration";

/** What a space's collaboration settings mean, in the words its settings screen uses. */

export const FROM: Record<CollaborationFrom, { label: string; comments: string; suggestions: string }> = {
  readers: { label: "Everyone who can read it", comments: "Anyone who can open this space can comment on its pages.", suggestions: "Anyone who can open this space can suggest a change to a doc, which its editors accept or turn down." },
  editors: { label: "Its editors", comments: "Only the people who can edit this space comment on its pages.", suggestions: "Only the people who can edit this space suggest changes." },
};

export const ASKS: Record<ReviewAsks, { label: string; hint: string }> = {
  watchers: { label: "The page's editors who watch it", hint: "Or, when none of them does, the people managing this space, so no suggestion goes unseen." },
  editors: { label: "Every editor of the page", hint: "Everyone who can edit the space is asked." },
  managers: { label: "The people managing this space", hint: "Only they are asked." },
};

/** The settings as a reader of the space sees them: one sentence each. */
export const COLLABORATION_SAYS = (c: SpaceCollaboration): string[] => [
  FROM[c.commentsFrom].comments,
  FROM[c.suggestionsFrom].suggestions,
  `A suggestion is sent for review to ${ASKS[c.reviewAsks].label.charAt(0).toLowerCase()}${ASKS[c.reviewAsks].label.slice(1)}.`,
];
