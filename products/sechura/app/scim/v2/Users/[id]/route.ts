import { scimRoute } from "@/lib/scim/http";
import { deleteUser, getUser, patchUser, replaceUser } from "@/lib/scim/service";

export const dynamic = "force-dynamic";

export const GET = scimRoute(getUser, { action: "users.get", read: true, targetType: "user" });
export const PUT = scimRoute(replaceUser, { action: "user.update", body: true, targetType: "user" });
export const PATCH = scimRoute(patchUser, { action: "user.update", body: true, targetType: "user" });
/** DELETE deactivates, never deletes (O-32). */
export const DELETE = scimRoute(deleteUser, { action: "user.delete", targetType: "user" });
