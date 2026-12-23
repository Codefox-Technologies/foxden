import { scimStatic } from "@/lib/scim/http";
import { listResponse, schemas } from "@/lib/scim/resources";

export const dynamic = "force-dynamic";

export const GET = scimStatic((base) => { const all = schemas(base); return listResponse(all, all.length, 1); });
