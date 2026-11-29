import { isRoleValid } from "../auth/grants.ts";
import type { AppId } from "../contracts/events.ts";
import { NON_PROVISIONABLE_DOMAINS, domainOf, normalizeEmail } from "../tenancy/domains.ts";
import type { DirectorySnapshot, DirectoryUser } from "./types.ts";

/**
 * Turn a directory snapshot, the operator's rules and the people a consumer
 * already has into the writes that make them agree — and the rows that cannot
 * be decided safely.
 *
 * Pure: no database, no clock, no network. The consumer owns the tables and
 * applies the actions; this module decides.
 *
 * **One person per email.** Matching is by normalised email. An existing
 * person with the address is updated, never duplicated; two directory users
 * with one address are a problem, not two people. The provider's subject is
 * bound onto a person only when the tenant has proved it owns the address's
 * domain — otherwise a tenant could set a member's `mail` to somebody else's
 * address and take over their account (the nOAuth pattern `../auth/entra.ts`
 * refuses at sign-in).
 *
 * **The directory only ever undoes what the directory did.** It revokes a
 * grant only when the grant is rule-sourced, and reactivates a person only
 * when it was the directory that suspended them. A grant or a suspension an
 * operator made by hand is never touched.
 *
 * **Problems skip rows, not the run.** Unlike the one-shot importer
 * (`products/admin/apps/auth/src/modules/import/service.ts`), a sync runs
 * again tomorrow: a row with a problem is reported and left exactly as it is,
 * and every other row applies.
 *
 * Applying the actions and planning again yields no actions.
 */

/**
 * Members of `groupId` (or every active directory user, for `"*"`) get `role`
 * in `app`. `role` is the app's own word, checked against its vocabulary and
 * never mapped across apps. Rules are ordered: when two give one person a role
 * in the same app, the first wins.
 */
export interface DirectoryRule {
  groupId: string;
  app: AppId;
  role: string;
}

export interface CurrentGrant {
  app: AppId;
  role: string;
  /** True when a rule made this grant. Only these are ever revoked or changed. */
  ruleSourced: boolean;
}

/** A person the consumer already has, in the org this directory feeds. */
export interface CurrentPerson {
  email: string;
  /**
   * The subject of THIS provider bound to the person, or null. A bound person
   * is one the directory speaks for: suspended when the directory disables
   * them or drops them.
   */
  subject: string | null;
  status: "active" | "suspended";
  /** True when the current suspension was a `suspend` action from this planner. */
  suspendedByDirectory: boolean;
  grants: CurrentGrant[];
}

export type DirectoryAction =
  /** A new active person bound to `subject`. Planned only for a user some rule grants to; the grants follow as `grant` actions. */
  | { kind: "create"; email: string; name: string; subject: string }
  /** Bind the directory subject onto an existing, unbound person with the same email. */
  | { kind: "link_subject"; email: string; subject: string }
  /** Set the person's grant in `app` to `role`, rule-sourced (replacing a rule-sourced grant with another role). */
  | { kind: "grant"; email: string; app: AppId; role: string }
  /** Remove the person's rule-sourced grant in `app`: no rule gives it any more. */
  | { kind: "revoke"; email: string; app: AppId }
  /** Suspend a bound person the directory disabled or no longer lists; record it as the directory's suspension. */
  | { kind: "suspend"; email: string }
  /** Lift a suspension the directory made, now that the user is active again. */
  | { kind: "reactivate"; email: string };

/**
 * Every way the planner declines a row, as a closed set — codes an operator
 * reads in a report and a runbook documents. Names follow the importer's where
 * the meaning is the same.
 */
export const DIRECTORY_PROBLEM_CODES = [
  /** The address is on a freemail/disposable domain. */
  "freemail_domain",
  /** The address's domain is not one the tenant has verified: no create, no subject bind. */
  "unverified_domain",
  /** The person is bound to another subject, or the subject to another person. */
  "existing_link_conflict",
  /** A rule's role is not a word its app accepts. That app gets no grant or revoke this run. */
  "role_unknown",
  /** Two directory users share one address. Neither is applied. */
  "duplicate_email_in_directory",
] as const;

export type DirectoryProblemCode = (typeof DIRECTORY_PROBLEM_CODES)[number];

export interface DirectoryProblem {
  code: DirectoryProblemCode;
  /** The email the problem is about, or `app:role` for a rule. */
  ref: string;
  detail: string;
}

export interface DirectoryPlan {
  actions: DirectoryAction[];
  problems: DirectoryProblem[];
}

const FREEMAIL = new Set(NON_PROVISIONABLE_DOMAINS);

export function planDirectorySync(input: {
  snapshot: DirectorySnapshot;
  rules: readonly DirectoryRule[];
  current: readonly CurrentPerson[];
}): DirectoryPlan {
  const { snapshot } = input;
  const actions: DirectoryAction[] = [];
  const problems: DirectoryProblem[] = [];

  // Rules: an app with any invalid rule is frozen, so a typo cannot revoke
  // everything the valid rules used to give.
  const frozen = new Set<AppId>();
  for (const rule of input.rules) {
    if (!isRoleValid(rule.app, rule.role)) {
      frozen.add(rule.app);
      problems.push({
        code: "role_unknown",
        ref: `${rule.app}:${rule.role}`,
        detail: `"${rule.role}" is not a ${rule.app} role; no ${rule.app} grants change until the rule is fixed`,
      });
    }
  }
  const rules = input.rules.filter((r) => !frozen.has(r.app));
  const groupMembers = new Map(snapshot.groups.map((g) => [g.id, new Set(g.memberSubjects)]));

  /** The role per app the rules give this user — first matching rule wins. */
  const desiredFor = (user: DirectoryUser): Map<AppId, string> => {
    const desired = new Map<AppId, string>();
    if (!user.active) return desired;
    for (const rule of rules) {
      if (desired.has(rule.app)) continue;
      if (rule.groupId === "*" || groupMembers.get(rule.groupId)?.has(user.subject)) {
        desired.set(rule.app, rule.role);
      }
    }
    return desired;
  };

  const people = new Map(input.current.map((p) => [normalizeEmail(p.email), p]));
  const bySubject = new Map(
    input.current.filter((p) => p.subject !== null).map((p) => [p.subject!, normalizeEmail(p.email)]),
  );
  const verified = new Set(snapshot.verifiedDomains.map((d) => d.toLowerCase()));

  const usersByEmail = new Map<string, DirectoryUser[]>();
  for (const user of snapshot.users) {
    const email = normalizeEmail(user.email);
    usersByEmail.set(email, [...(usersByEmail.get(email) ?? []), { ...user, email }]);
  }

  /** Emails whose person must not be touched at all this run. */
  const skipped = new Set<string>();
  const skip = (code: DirectoryProblemCode, email: string, detail: string) => {
    skipped.add(email);
    problems.push({ code, ref: email, detail });
  };

  const decided: { user: DirectoryUser; person: CurrentPerson | undefined }[] = [];
  for (const email of [...usersByEmail.keys()].sort()) {
    const users = usersByEmail.get(email)!;
    const domain = domainOf(email);
    const person = people.get(email);

    if (users.length > 1) {
      skip("duplicate_email_in_directory", email, `${users.length} directory users share this address`);
      continue;
    }
    const user = users[0]!;
    if (FREEMAIL.has(domain)) {
      skip("freemail_domain", email, `${domain} is a freemail/disposable domain`);
      continue;
    }
    if (!verified.has(domain)) {
      skip("unverified_domain", email, `${domain} is not a verified domain of this tenant`);
      continue;
    }
    const holder = bySubject.get(user.subject);
    if ((person?.subject && person.subject !== user.subject) || (holder !== undefined && holder !== email)) {
      skip("existing_link_conflict", email, "this address and this directory user are bound to different people");
      if (holder !== undefined) skipped.add(holder);
      continue;
    }
    decided.push({ user, person });
  }

  for (const { user, person } of decided) {
    const { email } = user;
    if (skipped.has(email)) continue;
    const desired = desiredFor(user);

    if (!person) {
      if (desired.size === 0) continue;
      actions.push({ kind: "create", email, name: user.name, subject: user.subject });
      for (const [app, role] of desired) actions.push({ kind: "grant", email, app, role });
      continue;
    }

    if (person.subject === null) actions.push({ kind: "link_subject", email, subject: user.subject });

    if (!user.active) {
      if (person.status === "active") actions.push({ kind: "suspend", email });
      continue;
    }
    if (person.status === "suspended" && person.suspendedByDirectory) actions.push({ kind: "reactivate", email });

    const held = new Map(person.grants.map((g) => [g.app, g]));
    for (const [app, role] of desired) {
      const grant = held.get(app);
      // A manual grant in the app wins over any rule.
      if (!grant || (grant.ruleSourced && grant.role !== role)) actions.push({ kind: "grant", email, app, role });
    }
    for (const grant of person.grants) {
      if (grant.ruleSourced && !frozen.has(grant.app) && !desired.has(grant.app)) {
        actions.push({ kind: "revoke", email, app: grant.app });
      }
    }
  }

  // Bound people the directory no longer lists at all.
  const listed = new Set(snapshot.users.map((u) => u.subject));
  for (const [email, person] of [...people].sort(([a], [b]) => a.localeCompare(b))) {
    if (person.subject === null || listed.has(person.subject) || skipped.has(email)) continue;
    if (person.status === "active") actions.push({ kind: "suspend", email });
  }

  return { actions, problems };
}
