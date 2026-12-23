import { scimStatic } from "@/lib/scim/http";
import { listResponse, resourceTypes } from "@/lib/scim/resources";

export const dynamic = "force-dynamic";

export const GET = scimStatic((base) => { const all = resourceTypes(base); return listResponse(all, all.length, 1); });
