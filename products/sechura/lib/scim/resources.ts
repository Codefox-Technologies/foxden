import { createHash } from "node:crypto";
import type { Id } from "@/lib/core/types";

/**
 * Only what Sechura really stores is described or returned: no roles, no password, no groups list on a
 * User. Versions are weak ETags over the content (everything but `meta`), so a change made by hand is a
 * new version too.
 */
export const URN = {
  user: "urn:ietf:params:scim:schemas:core:2.0:User",
  group: "urn:ietf:params:scim:schemas:core:2.0:Group",
  list: "urn:ietf:params:scim:api:messages:2.0:ListResponse",
  error: "urn:ietf:params:scim:api:messages:2.0:Error",
  patch: "urn:ietf:params:scim:api:messages:2.0:PatchOp",
  spc: "urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig",
  resourceType: "urn:ietf:params:scim:schemas:core:2.0:ResourceType",
  schema: "urn:ietf:params:scim:schemas:core:2.0:Schema",
} as const;

export const MAX_RESULTS = 200;

export function etagOf(content: unknown): string {
  return `W/"${createHash("sha256").update(JSON.stringify(content)).digest("base64url").slice(0, 27)}"`;
}

/** `*`, or one of a comma list (weak comparison). */
export function etagMatches(header: string | null, version: string): boolean {
  if (header === null) return false;
  const strip = (t: string) => t.trim().replace(/^W\//, "");
  return header.split(",").some((t) => t.trim() === "*" || strip(t) === strip(version));
}

export interface UserView {
  id: Id; userName: string; externalId: string | null;
  givenName: string | null; familyName: string | null; formatted: string | null;
  name: string;
  email: string; active: boolean; created: Date; lastModified: Date;
}

export function userResource(v: UserView, base: string): { resource: Record<string, unknown>; version: string } {
  const content = {
    schemas: [URN.user],
    id: v.id,
    ...(v.externalId ? { externalId: v.externalId } : {}),
    userName: v.userName,
    name: {
      formatted: v.formatted ?? v.name,
      ...(v.givenName ? { givenName: v.givenName } : {}),
      ...(v.familyName ? { familyName: v.familyName } : {}),
    },
    displayName: v.name,
    emails: [{ value: v.email, type: "work", primary: true }],
    active: v.active,
  };
  const version = etagOf(content);
  return {
    version,
    resource: { ...content, meta: { resourceType: "User", created: v.created.toISOString(), lastModified: v.lastModified.toISOString(), location: `${base}/Users/${v.id}`, version } },
  };
}

export interface GroupView {
  id: Id; displayName: string; externalId: string | null;
  members: Array<{ id: Id; name: string }>;
  created: Date; lastModified: Date;
}

export function groupResource(v: GroupView, base: string): { resource: Record<string, unknown>; version: string } {
  const content = {
    schemas: [URN.group],
    id: v.id,
    ...(v.externalId ? { externalId: v.externalId } : {}),
    displayName: v.displayName,
    members: v.members.map((m) => ({ value: m.id, display: m.name, type: "User", $ref: `${base}/Users/${m.id}` })),
  };
  const version = etagOf(content);
  return {
    version,
    resource: { ...content, meta: { resourceType: "Group", created: v.created.toISOString(), lastModified: v.lastModified.toISOString(), location: `${base}/Groups/${v.id}`, version } },
  };
}

/** RFC 7644 §3.4.2.5, on top-level attributes. `schemas` and `id` always stay. */
export interface Projection { attributes: string[] | null; excluded: string[] }

export function readProjection(url: URL): Projection {
  const list = (name: string) => (url.searchParams.get(name) ?? "").split(",").map((s) => s.trim().replace(/^urn:ietf:params:scim:schemas:core:2\.0:(user|group):/i, "").split(".")[0]!.toLowerCase()).filter(Boolean);
  const attributes = list("attributes");
  return { attributes: attributes.length ? attributes : null, excluded: list("excludedAttributes") };
}

export function project(resource: Record<string, unknown>, p: Projection): Record<string, unknown> {
  if (!p.attributes && !p.excluded.length) return resource;
  const keep = (k: string) => k === "schemas" || k === "id"
    || (p.attributes ? p.attributes.includes(k.toLowerCase()) : !p.excluded.includes(k.toLowerCase()));
  return Object.fromEntries(Object.entries(resource).filter(([k]) => keep(k)));
}

export function listResponse(resources: unknown[], total: number, startIndex: number): Record<string, unknown> {
  return { schemas: [URN.list], totalResults: total, startIndex, itemsPerPage: resources.length, Resources: resources };
}

export function serviceProviderConfig(base: string): Record<string, unknown> {
  return {
    schemas: [URN.spc],
    patch: { supported: true },
    bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
    filter: { supported: true, maxResults: MAX_RESULTS },
    changePassword: { supported: false },
    sort: { supported: false },
    etag: { supported: true },
    authenticationSchemes: [{
      type: "oauthbearertoken", name: "Bearer token", primary: true,
      description: "A SCIM token an admin mints in Sechura under Settings, then Directory (SCIM). Send it as Authorization: Bearer.",
    }],
    meta: { resourceType: "ServiceProviderConfig", location: `${base}/ServiceProviderConfig` },
  };
}

export function resourceTypes(base: string): Array<Record<string, unknown>> {
  return [
    { schemas: [URN.resourceType], id: "User", name: "User", endpoint: "/Users", description: "A member of this workspace", schema: URN.user, meta: { resourceType: "ResourceType", location: `${base}/ResourceTypes/User` } },
    { schemas: [URN.resourceType], id: "Group", name: "Group", endpoint: "/Groups", description: "A team SCIM made", schema: URN.group, meta: { resourceType: "ResourceType", location: `${base}/ResourceTypes/Group` } },
  ];
}

const attr = (name: string, type: string, more: Record<string, unknown> = {}) => ({
  name, type, multiValued: false, required: false, caseExact: false, mutability: "readWrite", returned: "default", uniqueness: "none", ...more,
});

export function schemas(base: string): Array<Record<string, unknown>> {
  return [
    {
      schemas: [URN.schema], id: URN.user, name: "User", description: "A member of this workspace. Sechura keeps one email address, the one its people sign in with.",
      attributes: [
        attr("userName", "string", { required: true, uniqueness: "server" }),
        attr("externalId", "string", { caseExact: true }),
        attr("name", "complex", { subAttributes: [attr("formatted", "string"), attr("givenName", "string"), attr("familyName", "string")] }),
        attr("displayName", "string"),
        attr("emails", "complex", { multiValued: true, subAttributes: [attr("value", "string"), attr("type", "string"), attr("primary", "boolean")] }),
        attr("active", "boolean"),
      ],
      meta: { resourceType: "Schema", location: `${base}/Schemas/${URN.user}` },
    },
    {
      schemas: [URN.schema], id: URN.group, name: "Group", description: "A team in this workspace that SCIM made.",
      attributes: [
        attr("displayName", "string", { required: true, uniqueness: "server" }),
        attr("externalId", "string", { caseExact: true }),
        attr("members", "complex", {
          multiValued: true,
          subAttributes: [attr("value", "string", { caseExact: true, mutability: "immutable" }), attr("display", "string", { mutability: "readOnly" }), attr("type", "string", { mutability: "immutable" }), attr("$ref", "reference", { mutability: "immutable" })],
        }),
      ],
      meta: { resourceType: "Schema", location: `${base}/Schemas/${URN.group}` },
    },
  ];
}
