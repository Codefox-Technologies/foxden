import { scimRoute } from "@/lib/scim/http";
import { deleteGroup, getGroup, patchGroup, replaceGroup } from "@/lib/scim/service";

export const dynamic = "force-dynamic";

export const GET = scimRoute(getGroup, { action: "groups.get", read: true, targetType: "group" });
export const PUT = scimRoute(replaceGroup, { action: "group.update", body: true, targetType: "group" });
export const PATCH = scimRoute(patchGroup, { action: "group.update", body: true, targetType: "group" });
/** DELETE archives the team, never deletes it. */
export const DELETE = scimRoute(deleteGroup, { action: "group.delete", targetType: "group" });
