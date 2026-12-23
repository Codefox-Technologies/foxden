import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { OWNER_CHIP, ROLE_COPY } from "@codefox/shared/access/copy.ts";
import { accessFeedConfigured } from "@/lib/access/feed";
import { count } from "@/lib/audience/words";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { HEAD } from "@/lib/brand/head";
import { fennecSource } from "@/lib/fennec/link";
import { companyAddress, refuseWithoutAddress } from "@/lib/company/address";
import { ownCompanyName } from "@/lib/company/name";
import type { DbOrTx } from "@/lib/db/client";
import { listDomains } from "@/lib/mail/domains";
import { listSenders } from "@/lib/mail/senders";
import { mailSetInAdmin } from "@/lib/mail/status";
import { PROVIDER_COPY } from "@/lib/mail/words";
import { mailIdentity, mailService } from "@/lib/email/transport";
import { canCarry, servicesInUse } from "@/lib/delivery/router";
import { settingsInAdmin } from "@/lib/settings/in-admin";
import { aiReady } from "@/lib/ai/client";
import { getVoice } from "@/lib/studio/voice";
import { STUDIO_COPY, VOICE_FROM_SITE } from "@/lib/studio/words";
import { opensAdmin, serverSetupUrl, workspaceProfile } from "@/lib/settings/workspace";
import { campaignRecipients, homeChecks, instanceSettings } from "@/lib/db/schema";
import { broken, connectedStep, domainResult, incomplete, missing, result, unverified, type Connection } from "./health";
import { accessHealth, aiHealth, feedCheckId, fennecHealth } from "./shared";
import { canChoose, CHOICE_MANAGER, CHOICES, CHOICE_HINT, FIRST_QUESTION, type TrackId } from "./choices";
import { progress, trackSteps } from "./tracks";

export type StartStepId =
  | "company" | "postal" | "people" | "ai" | "fennec"
  | "voice" | "mail" | "domain" | "sender" | "contacts" | "campaign"
  | "posting" | "social_account" | "post"
  | "outreach_domain" | "mailbox" | "rules" | "sequence" | "cape" | "culpeo" | "arctic"
  | "ad_key" | "ad_account" | "audience" | "page" | "site" | "page_domain" | "watch" | "sources";

export interface StartStep {
  id: StartStepId;
  label: string;
  detail: string;
  done: boolean;
  /** Null when it is not this viewer's to do. */
  href: string | null;
  external?: boolean;
  manager?: boolean;
  optional?: boolean;
  connections?: Connection[];
  alternative?: { label: string; href: string };
}

const MANAGER = `A person who ${ROLE_COPY.admin.label.toLowerCase()} ${HEAD.name} does this.`;

export interface StartTrack {
  id: TrackId;
  label: string;
  steps: StartStep[];
  complete: number;
  total: number;
  done: boolean;
}

export interface Start {
  canChoose: boolean;
  /** The original six email steps, kept for clients of get_start_steps. */
  steps: StartStep[];
  shared: StartStep[];
  tracks: StartTrack[];
  over: boolean;
  lastRun?: string;
}

/** One next action for the head band and the tool. A person without access can still see who can help. */
export function nextStart(start: Start) {
  if (start.over) return null;
  if (!start.tracks.length) return {
    step: "choose", label: FIRST_QUESTION, detail: start.canChoose ? CHOICE_HINT : CHOICE_MANAGER,
    page: start.canChoose ? "#first-steps" : null, external: false, remaining: 1,
  };
  const needed = start.tracks.filter((track) => !track.done).flatMap((t) => t.steps.filter((s) => !s.optional && !s.done));
  const failures = [...needed, ...start.shared].filter(broken);
  const step = failures.find((s) => s.href) ?? needed.find((s) => s.href) ?? failures[0] ?? needed[0];
  if (!step) return null;
  const failed = step.connections?.find((c) => !c.optional && c.status === "Not working");
  return {
    step: step.id, label: step.label, detail: step.href && failed ? failed.finding : step.detail,
    page: step.href, external: !!step.external && !!step.href,
    remaining: needed.length + start.shared.filter(broken).length,
  };
}

/** Never send somebody to a page that will turn them away. */
function forViewer(step: StartStep, manage: boolean, owner: boolean): StartStep {
  if (step.external) {
    const detail = `${step.detail} Set in Admin.${owner ? "" : ` Ask the ${OWNER_CHIP}.`}`.trim();
    return { ...step, href: owner ? step.href : null, detail };
  }
  if (step.manager && !manage) return { ...step, href: null, alternative: undefined, detail: step.done ? step.detail : `${step.detail} ${MANAGER}`.trim() };
  return step;
}

function toneLine(tone: string): string {
  const flat = tone.replace(/\s+/g, " ").trim();
  if (flat.length <= 120) return flat;
  const cut = flat.slice(0, 120);
  const space = cut.lastIndexOf(" ");
  return `${(space > 60 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, "")}…`;
}

const START_FENNEC = {
  reading: "Fennec's contacts are being read in now: there is nothing to import.",
  empty: "Fennec is linked and has nobody to bring in yet. Add people there, import a file, or add someone by hand.",
  offer: "Link Fennec, your CRM, and its contacts come in by themselves. Or import a CSV file or Mailchimp's export, share a subscribe form, or add someone by hand.",
} as const;

/** Observe the new state after a choice or check without running another probe. */
export async function recordStartProgress(db: DbOrTx, user: User) {
  await startSteps(db, user, true, "progress");
}

/** The tool always gets the original email list. Home skips those reads when nobody chose email. */
export async function startSteps(db: DbOrTx, user: User, homeOnly = false, checkTarget?: string): Promise<Start> {
  const p = await progress(db);
  const selected = CHOICES.filter((choice) => p.selected.includes(choice.id));
  const established = p.sent || p.established;
  if (homeOnly && !selected.length) return { canChoose: canChoose(user), over: established, tracks: [], shared: [], steps: [] };

  const manage = canManage(user);
  const inAdmin = settingsInAdmin();
  const server = serverSetupUrl();
  const [own, address, owner, profile, ai, fennec, checks, required] = await Promise.all([
    ownCompanyName(db),
    companyAddress(db),
    opensAdmin(user),
    workspaceProfile(),
    checkTarget && checkTarget !== "all" && checkTarget !== "ai:gateway" ? missing("") : aiHealth(db, !!checkTarget, homeOnly),
    fennecHealth(db),
    db.select().from(homeChecks),
    refuseWithoutAddress(db),
  ]);
  const view = (s: StartStep) => forViewer(s, manage, owner);
  const name = profile?.name ?? own;
  const company = view({
    id: "company", label: "Company name", done: !!name, manager: true,
    detail: name || "Shown on pages and messages.",
    href: inAdmin.company ?? "/settings/sending#company", external: !!inAdmin.company,
  });
  const postal = view({
    id: "postal", label: "Postal address", done: !!address, manager: true, optional: !required,
    detail: address?.split("\n")[0] ?? (required ? "Your company requires an address before sending email." : "For email footers."),
    href: inAdmin.company ?? "/settings/sending#postal-address", external: !!inAdmin.company,
  });
  const { people } = p;
  const answers = new Map(checks.map((c) => [c.id, c]));
  const feed = inAdmin.people || accessFeedConfigured() ? accessHealth(answers) : null;
  const shared: StartStep[] = [
    company, ...(!required || !p.selected.includes("email") ? [postal] : []),
    view({ id: "people", label: `People who use ${HEAD.name}`, done: feed ? feed.status === "Connected" || feed.status === "Set, not checked" : people > 1, optional: !inAdmin.people, manager: true,
      detail: people > 1 ? `${people} people have accounts.` : "Invite a teammate.", href: inAdmin.people ?? "/settings/people", external: !!inAdmin.people,
      connections: feed ? [feed] : undefined }),
    view(connectedStep({ id: "ai", label: "AI for drafts", optional: true, detail: "",
      href: server ? new URL("/server/connections#ai", server).toString() : "/settings/studio#ai", external: !!server }, [ai])),
    view(connectedStep({ id: "fennec", label: "Contacts and deals in Fennec", manager: true, optional: true,
      detail: "", href: "/settings/connections#fennec" }, [fennec])),
  ];
  // Older clients expect one company step pointing to whichever part still needs attention.
  const identity: StartStep = {
    ...(!name ? company : postal),
    id: "company",
    label: "Say who you are",
    optional: false,
    done: !!name && !!address,
    detail: name && address ? `${name}, ${address.split("\n")[0]}` : !name ? company.detail : postal.detail,
  };
  const email = !homeOnly || p.selected.includes("email") ? await emailSteps(db, manage, owner, p.sent, !!checkTarget) : [];
  const steps = email.length ? [identity, ...email] : [];
  const tracks = await Promise.all(selected.map(async ({ id, label }) => {
    const items = id === "email" ? (required ? [postal, ...email] : email) : (await trackSteps(db, id, p, answers, user.id)).map(view);
    const needed = items.filter((s) => !s.optional);
    const complete = needed.filter((s) => s.done).length;
    const total = needed.length;
    const finished = p.finished.includes(id);
    // Keep a company milestone, independent of the viewer. Later edits, pauses and removals are not setup.
    if (homeOnly && (!checkTarget || checkTarget === "progress") && !finished && complete === total) {
      await db.update(instanceSettings).set({
        finishedStartTracks: sql`array_append(finished_start_tracks, ${id}::text)`,
      }).where(sql`id = 'default' AND ${id} = ANY(start_tracks) AND NOT (${id} = ANY(finished_start_tracks))`);
    }
    const done = (finished || complete === total) && !items.some(broken);
    return { id, label, steps: items, complete, total, done };
  }));
  for (const step of [...shared, ...email, ...tracks.filter((t) => t.id !== "email").flatMap((t) => t.steps)]) {
    for (const c of step.connections ?? []) {
      const last = answers.get(step.id === "people" ? feedCheckId() : `${step.id}:${c.id}`);
      if (step.id === "social_account" && c.status === "Not working" && last?.result === "failed" && last.checkedAt &&
        (!c.checkedAt || last.checkedAt > new Date(c.checkedAt))) c.checkedAt = last.checkedAt.toISOString();
      if (!c.id) continue;
      if (c.canCheck !== false) incomplete(c, last?.incompleteAt);
      if (c.canCheck !== false && last?.askedAt && (!c.checkedAt || last.askedAt > new Date(c.checkedAt)) &&
        (!c.incompleteAt || last.askedAt > new Date(c.incompleteAt))) {
        c.askedAt = last.askedAt.toISOString();
        delete c.incompleteAt;
        const source = step.id === "sources" ? `${c.finding}. ` : "";
        c.finding = `${source}Read requested. The answer comes when the read finishes.`;
      } else if (c.status === "Not answering") {
        c.finding = `${c.finding}. The last reads could not finish.`;
      }
    }
  }
  const lastRun = answers.get("all")?.startedAt?.toISOString();
  return { canChoose: canChoose(user), steps, shared, tracks, lastRun, over: selected.length ? tracks.every((t) => t.done) && !shared.some(broken) : established };
}

async function emailSteps(db: DbOrTx, manage: boolean, owner: boolean, sent: boolean, checking: boolean): Promise<StartStep[]> {
  const [domains, senders, counted, inUse, voice, ai] = await Promise.all([
    listDomains(db),
    listSenders(db),
    db.execute(sql`SELECT count(*)::int AS contacts FROM contacts WHERE archived_at IS NULL`),
    servicesInUse(db),
    getVoice(db),
    checking ? false : aiReady("best"),
  ]);
  const contacts = Number(counted[0]?.contacts ?? 0);
  const suite = mailService();
  const sender = senders.find((s) => s.isDefault) ?? senders[0] ?? null;
  const services = [inUse.main, inUse.fallback].filter((r) => r !== null);
  const own = inUse.main && inUse.main.kind !== "suite";
  const mailInAdmin = own ? null : mailSetInAdmin();
  const checks: Connection[] = inUse.main ? [] : [missing("Choose a main mail service.")];
  for (const row of services) {
    if (row.kind !== "suite") {
      const refused = row.state === "refused" || row.restCause === "key" || row.restCause === "reputation";
      const available = canCarry(row);
      const resting = row.state === "resting" && (row.restCause === "outage" || row.restCause === "capacity");
      const connection = !available ? missing(`${row.name} is unavailable. Check the service settings.`)
        : refused ? result(row.id, row.checkedAt, false, `${row.name} refused mail. Check its credentials and service status.`)
        : resting ? result(row.id, row.checkedAt, true, `${row.name} is resting. ${row.restCause === "outage" ? "The service did not answer." : "The service reached its sending limit."}`)
        : result(row.id, row.checkedAt, row.state === "ready" ? true : null, row.name);
      connection.since = row.updatedAt;
      checks.push(connection);
    } else if (suite.on) {
      // The suite's own check only reads settings. Look for an actual hand-off under this provider identity.
      const [last] = await db.select({ at: campaignRecipients.sentAt }).from(campaignRecipients)
        .where(and(eq(campaignRecipients.firstProvider, mailIdentity()), isNotNull(campaignRecipients.sentAt)))
        .orderBy(desc(campaignRecipients.sentAt)).limit(1);
      const bad = row.state === "refused" || row.restCause === "key" || row.restCause === "reputation";
      const suiteCheck = result(row.id, bad ? row.checkedAt : last?.at ?? null, bad ? false : last?.at ? true : null,
        bad ? "The mail service stopped accepting messages. Check the service settings."
          : suite.provider === "captured" ? "The test mailbox keeps all mail on this server."
          : last?.at ? "The mail service accepted a message." : `${PROVIDER_COPY[suite.provider]} is set. Only a send can confirm it.`);
      checks.push(!bad && !last?.at ? unverified(row.id, suiteCheck.finding) : suiteCheck);
    } else {
      checks.push(missing("Mail for this server is off."));
    }
    const connection = checks.at(-1)!;
    if (row.kind === "suite") connection.canCheck = false;
    if (row.use === "fallback") {
      connection.optional = true;
      connection.finding = `Optional fallback. ${connection.finding}`;
    }
  }
  // With AI on, the step leads to the website reading beside the form; the form alone needs no AI.
  const voiceStep: StartStep = {
    id: "voice", optional: true,
    label: STUDIO_COPY.setVoice,
    done: voice !== null,
    detail: voice ? toneLine(voice.tone) || `Version ${voice.version}.` : ai && manage ? VOICE_FROM_SITE.startDetail : VOICE_FROM_SITE.startDetailAlone,
    href: !manage ? null : ai ? "/settings/studio#voice-from-site" : "/settings/studio#voice",
  };
  if (!voiceStep.done && !manage) voiceStep.detail = `${voiceStep.detail} ${MANAGER}`;

  const mailStep = connectedStep({
    id: "mail", label: mailInAdmin ? "Connect a mail service in Foxden Admin" : "Connect a mail service",
    detail: checks.some((c) => !c.optional && c.id) ? "" : mailInAdmin ? `Choose a sender under Server, Connections, or add a mail service in ${HEAD.name}.`
      : "Set up a service for sending emails.",
    href: mailInAdmin ?? "/settings/sending#services", manager: true, external: !!mailInAdmin,
  }, checks);

  const domain = connectedStep({
    id: "domain", label: "Add your sending domain and check it",
    detail: domains.length ? "" : "Add the DNS records for your sending domain.",
    href: "/settings/sending#domains", manager: !domains.length,
  }, domains.map((d) => ({ ...domainResult(d), optional: !!sender && d.id !== sender.domainId })));

  const senderStep: StartStep = {
    id: "sender",
    label: "Add a sender",
    done: sender !== null,
    detail: sender ? `${sender.name}, ${sender.email}` : "Choose a name, address and reply address.",
    href: manage || sender ? "/settings/sending#senders" : null,
  };
  if (!senderStep.done && !manage) senderStep.detail = `${senderStep.detail} ${MANAGER}`;

  const fennec = contacts > 0 ? null : await fennecSource(db);
  const contactsStep: StartStep = {
    id: "contacts",
    label: "Bring in your contacts",
    done: contacts > 0,
    detail: contacts > 0 ? `${count(contacts, "contact", "contacts")} so far.` : fennec ? START_FENNEC[fennec.state] : "Import a CSV file or Mailchimp's export, share a subscribe form, or add someone by hand.",
    // Where Fennec can fill it, the Contacts page says how and offers the rest beside it.
    href: contacts > 0 || fennec ? "/contacts" : "/contacts?import=1",
  };

  const campaign: StartStep = {
    id: "campaign",
    label: "Write your first email and send it",
    done: sent,
    detail: manage
      ? "Choose recipients, check the email and send or schedule it."
      : `Start from a template, choose who gets it and check it. ${MANAGER.replace("does this", "sends it")}`,
    href: "/campaigns?new=1",
  };

  return [voiceStep, forViewer(mailStep, manage, owner), forViewer(domain, manage, owner), senderStep, contactsStep, campaign];
}
