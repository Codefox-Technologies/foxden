import { DomainError } from "@/lib/core/errors";
import type { Actor } from "./actor";

export type Capability =
  | "records.read" | "records.write"
  /** Archive and restore records. Implied by records.write; only a role bundle withholds it. */
  | "records.archive"
  | "config.propose" | "config.approve"
  | "members.manage" | "boards.create" | "export"
  // SCIM's one capability: member principals' names, emails and active state, and the teams SCIM made.
  // Never roles, boards, guests, clients or agents (lib/principals/commands).
  | "directory.sync";

const MEMBER: Capability[] = ["records.read", "records.write", "records.archive", "config.propose", "boards.create", "export"];

/** What a role bundle may name: the member role's own capabilities, never an admin's. */
export const BUNDLE_CAPABILITIES: readonly Capability[] = MEMBER;
const ADMIN: Capability[] = [...MEMBER, "config.approve", "members.manage"];

/** What an admin may grant an agent: the member role's own capabilities, never an admin's. */
export const AGENT_CAPABILITIES: readonly Capability[] = MEMBER;

export const isMachineChannel = (ch: Actor["channel"]) => ch === "api_key" || ch === "oauth" || ch === "suite" || ch === "agent";

/**
 * A deactivated principal has none. Role bundles only NARROW a `member`: the role's set intersected with
 * `bundleCapabilities` (null when no bundle narrows). They never reach admins (the last-admin invariants),
 * guests, agents or automations. `records.archive` is implied by `records.write`, so a bundle can leave it
 * out.
 */
export function capabilitiesOf(actor: Actor): ReadonlySet<Capability> {
  const p = actor.principal;
  if (p.deactivatedAt) return new Set();
  let caps: Capability[];
  switch (p.kind) {
    case "member": caps = p.role === "admin" ? ADMIN : MEMBER; break;
    case "guest": caps = ["records.read", "records.write"]; break;
    case "agent": caps = p.capabilities.filter((c): c is Capability => (MEMBER as string[]).includes(c)); break;
    // The System principal acts on `internal`; an automation on `automation`, with the record capabilities
    // granted when it was published, never config or members.
    case "automation":
      caps = actor.channel === "internal" ? ADMIN
        : actor.channel === "automation" ? p.capabilities.filter((c): c is Capability => c === "records.read" || c === "records.write")
        : actor.channel === "scim" ? ["directory.sync"]
        : [];
      break;
    // A public link's reader: read only, and only on its own channel.
    case "public": caps = actor.channel === "public" ? ["records.read"] : []; break;
    default: caps = []; // clients never reach the staff access path
  }
  if (caps.includes("records.write") && !caps.includes("records.archive")) caps = [...caps, "records.archive"];
  if (p.kind === "member" && p.role !== "admin" && p.bundleCapabilities) {
    const keep = new Set(p.bundleCapabilities);
    caps = caps.filter((c) => keep.has(c));
  }
  if (isMachineChannel(actor.channel)) caps = caps.filter((c) => c !== "config.approve" && c !== "members.manage");
  if (actor.scope === "read") caps = caps.filter((c) => c === "records.read" || c === "export");
  return new Set(caps);
}

export function requireCapability(actor: Actor, cap: Capability): void {
  if (!capabilitiesOf(actor).has(cap)) throw new DomainError("forbidden", "You don't have permission to do that.");
}

/** ui + admin + recent sign-in. */
export function requireUiApproval(actor: Actor): void {
  if (actor.channel !== "ui" || actor.principal.role !== "admin") throw new DomainError("forbidden", "Only a manager can do that, from the app.");
  if (!actor.recentAuth) throw new DomainError("reauth_required", "Please sign in again to confirm.");
}

/** ui + recent sign-in, no admin needed (a board owner's own decisions). */
export function requireUiRecentAuth(actor: Actor): void {
  if (actor.channel !== "ui") throw new DomainError("forbidden", "That can only be done from the app.");
  if (!actor.recentAuth) throw new DomainError("reauth_required", "Please sign in again to confirm.");
}
