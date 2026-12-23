import { scimStatic } from "@/lib/scim/http";
import { schemas } from "@/lib/scim/resources";

export const dynamic = "force-dynamic";

export const GET = scimStatic((base, id) => schemas(base).find((s) => s.id === (id ? decodeURIComponent(id) : id)) ?? null);
