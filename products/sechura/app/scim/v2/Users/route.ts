import { scimRoute } from "@/lib/scim/http";
import { createUser, listUsers } from "@/lib/scim/service";

export const dynamic = "force-dynamic";

export const GET = scimRoute(listUsers, { action: "users.list", read: true });

export const POST = scimRoute(createUser, { action: "user.create", body: true });
