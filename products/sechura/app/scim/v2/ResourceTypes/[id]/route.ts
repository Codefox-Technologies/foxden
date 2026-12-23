import { scimStatic } from "@/lib/scim/http";
import { resourceTypes } from "@/lib/scim/resources";

export const dynamic = "force-dynamic";

export const GET = scimStatic((base, id) => resourceTypes(base).find((t) => t.id === id) ?? null);
