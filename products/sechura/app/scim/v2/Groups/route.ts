import { scimRoute } from "@/lib/scim/http";
import { createGroup, listGroups } from "@/lib/scim/service";

export const dynamic = "force-dynamic";

/** GET /scim/v2/Groups: the teams SCIM made (a hand-made team is never listed). */
export const GET = scimRoute(listGroups, { action: "groups.list", read: true });
export const POST = scimRoute(createGroup, { action: "group.create", body: true });
