/**
 * A demotion is the one role change that can leave somebody with no access at all: an administrator saw every
 * inbox and a member sees only granted ones, so an administrator who never held a grant becomes a member who
 * can see nothing. `PATCH /api/staff/:id/role` answers with the inboxes the account can now reach, which is what
 * this reads — the checkboxes to fix it are in the same row.
 *
 * Its own module, beside `StaffSettings.tsx` the way `components/list-view.ts` sits beside `ConversationList.tsx`:
 * the component's import chain reaches `next/link`, which does not load under `environment: "node"`, so a
 * decision that stays in the `.tsx` is a decision no test can call.
 */
export function strandedNotice(updated: { name: string; role: "admin" | "member"; inboxIds: string[] }): string {
  return updated.role === "member" && updated.inboxIds.length === 0
    ? `${updated.name} can now use Culpeo but sees no inbox yet. Tick the inboxes they should see.`
    : "";
}
