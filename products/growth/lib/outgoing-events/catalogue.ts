import { z } from "zod/v3";
import { EVENT_WORDS, type EventGroup } from "./words";

/**
 * Every event Growth posts to a destination. A new event is one entry here and one `emitGrowthEvent` at the single
 * place it happens.
 * Types are never renamed or removed: a receiver's code reads them. A field may be added to a type when it is an
 * id, a count, a time, an enum or the name of the company's own thing. A field that names a person needs a new
 * type, which a manager chooses anew.
 * Never in any schema: what a person wrote, a person's name or company, tags or attributes, consent evidence, a
 * token, an unsubscribe link, an IP address.
 * `person`: `yes` posts carry the contact block (their id, their Fennec id, and their email address where the
 * destination carries addresses); `id` only their id (an erase); `no` names nobody.
 */

export type EventKinds = "all" | "webhook";
export type EventPerson = "yes" | "id" | "no";
export type EventVolume = "low" | "medium" | "high";

interface EntryDef<S extends z.ZodRawShape, D extends z.ZodRawShape> {
  group: EventGroup;
  v: number;
  kinds: EventKinds;
  volume: EventVolume;
  person: EventPerson;
  subject: S;
  data: D;
  example: { subject: z.infer<z.ZodObject<S>>; data: z.infer<z.ZodObject<D>> };
  /**
   * The line a channel reads. `who` is the person's email address where the destination carries addresses, else null; a
   * line that names them starts with it, so turning addresses off can say Someone in a post still waiting.
   */
  line(data: z.infer<z.ZodObject<D>>, who: string | null): string;
  link(subject: z.infer<z.ZodObject<S>>, contactId: string | null): string;
  /** Ids and enum facts only. */
  suite?: boolean;
}

function entry<S extends z.ZodRawShape, D extends z.ZodRawShape>(def: EntryDef<S, D>) {
  return { ...def, subjectSchema: z.object(def.subject).strict(), dataSchema: z.object(def.data).strict() };
}

const id = (prefix: string) => z.string().regex(new RegExp(`^${prefix}_[A-Za-z0-9_-]{1,60}$`));
const name = z.string().min(1).max(200);
const count = z.number().int().min(0);
const contactPage = (contactId: string | null) => (contactId ? `/contacts/${contactId}` : "/contacts");
const someone = (who: string | null) => who ?? "Someone";
const people = (n: number) => (n === 1 ? "1 person" : `${n.toLocaleString("en-GB")} people`);

/** The contact a made-up example names: never a real one. */
export const EXAMPLE_CONTACT = { id: "con_Q8m2LrT0xWc4Ya1B", fennec_id: null, email: "dana@harbourcold.example" } as const;

export const CATALOGUE = {
  "growth.contact.created": entry({
    group: "people",
    v: 1,
    kinds: "all",
    volume: "low",
    person: "yes",
    subject: {},
    data: { via: z.enum(["screen", "tool", "signup", "guide"]) },
    example: { subject: {}, data: { via: "signup" } },
    line: (d, who) => `${who ?? "A new contact"} was added ${{ screen: "on a screen", tool: "by a tool", signup: "by a sign-up", guide: "by a guide request" }[d.via]}.`,
    link: (_s, c) => contactPage(c),
  }),
  "growth.contact.subscribed": entry({
    group: "people",
    v: 1,
    kinds: "all",
    volume: "low",
    person: "yes",
    subject: { topic_id: id("top") },
    data: {
      topic_name: name,
      confirmed: z.boolean(),
      basis: z.enum(["consent", "customer", "legitimate_interest", "unknown"]),
      source: z.enum(["member", "agent", "form", "fennec", "contact", "journey"]),
    },
    example: { subject: { topic_id: "top_T7nW2qLp9cXa" }, data: { topic_name: "Trade news", confirmed: true, basis: "consent", source: "form" } },
    line: (d, who) => `${someone(who)} subscribed to ${d.topic_name}${d.confirmed ? " (they confirmed by email)" : ""}.`,
    link: (_s, c) => contactPage(c),
  }),
  "growth.contact.unsubscribed": entry({
    group: "people",
    v: 1,
    kinds: "all",
    volume: "low",
    person: "yes",
    subject: { topic_id: id("top") },
    data: { topic_name: name, source: z.enum(["member", "agent", "form", "fennec", "contact", "journey"]), all_topics: z.boolean() },
    example: { subject: { topic_id: "top_T7nW2qLp9cXa" }, data: { topic_name: "Trade news", source: "contact", all_topics: false } },
    line: (d, who) => `${someone(who)} unsubscribed from ${d.topic_name}${d.all_topics ? " (they left everything)" : ""}.`,
    link: (_s, c) => contactPage(c),
  }),
  "growth.contact.suppressed": entry({
    group: "people",
    v: 1,
    kinds: "all",
    volume: "low",
    person: "yes",
    subject: {},
    data: { reason: z.enum(["unsubscribed", "bounced", "complained", "manual", "fennec"]) },
    example: { subject: {}, data: { reason: "bounced" } },
    line: (d, who) =>
      `${who ?? "An address"} went on the do-not-mail list (${{ unsubscribed: "unsubscribed from everything", bounced: "it bounced", complained: "marked as spam", manual: "put there by a person", fennec: "from Fennec" }[d.reason]}).`,
    link: (_s, c) => contactPage(c),
  }),
  "growth.contact.erased": entry({
    group: "people",
    v: 1,
    kinds: "all",
    volume: "low",
    person: "id",
    subject: {},
    data: {},
    example: { subject: {}, data: {} },
    line: () => "A contact was erased.",
    link: () => "/contacts",
  }),
  "growth.form.signed_up": entry({
    group: "forms",
    v: 1,
    kinds: "all",
    volume: "low",
    person: "yes",
    subject: { signup_id: id("fsu"), form_id: id("frm"), topic_ids: z.array(id("top")).max(50) },
    data: { form_name: name, state: z.enum(["confirmed", "pending"]) },
    example: { subject: { signup_id: "fsu_W4kP9mZr2Tq1", form_id: "frm_Hb7Lx2Rq9VnD", topic_ids: ["top_T7nW2qLp9cXa"] }, data: { form_name: "Spring open day", state: "pending" } },
    line: (d, who) => `${who ? `${who} signed up` : "A sign-up"} on ${d.form_name}${d.state === "pending" ? " (waiting for them to confirm)" : ""}.`,
    link: (s) => `/forms/${s.form_id}`,
    suite: true,
  }),
  "growth.import.finished": entry({
    group: "forms",
    v: 1,
    kinds: "all",
    volume: "low",
    person: "no",
    subject: { import_id: id("imp") },
    data: { kind: z.enum(["csv", "mailchimp"]), added: count, updated: count, skipped: count },
    example: { subject: { import_id: "imp_N3vQ8kLm2Xr7" }, data: { kind: "csv", added: 48, updated: 2, skipped: 0 } },
    line: (d) => `An import finished: ${d.added.toLocaleString("en-GB")} added, ${d.updated.toLocaleString("en-GB")} updated, ${d.skipped.toLocaleString("en-GB")} skipped.`,
    link: (s) => `/contacts/imports/${s.import_id}`,
  }),
  "growth.guide.requested": entry({
    group: "forms",
    v: 1,
    kinds: "all",
    volume: "low",
    person: "yes",
    subject: { guide_id: id("gde"), request_id: id("grq") },
    data: { guide_name: name },
    example: { subject: { guide_id: "gde_Pz4Rm8Kq2Wn6", request_id: "grq_Lc9Xv3Tn7Bq2" }, data: { guide_name: "The cold-chain buyer's guide" } },
    line: (d, who) => `${someone(who)} asked for ${d.guide_name}.`,
    link: (s) => `/guides/${s.guide_id}?show=requests`,
  }),
  "growth.campaign.sent": entry({
    group: "email",
    v: 1,
    kinds: "all",
    volume: "low",
    person: "no",
    subject: { campaign_id: id("cmp"), topic_id: id("top").nullable() },
    data: { campaign_name: name, topic_name: name.nullable(), handed: count },
    example: { subject: { campaign_id: "cmp_Rk8Wq2Zn5Lp3", topic_id: "top_T7nW2qLp9cXa" }, data: { campaign_name: "November trade offers", topic_name: "Trade news", handed: 4812 } },
    line: (d) => `${d.campaign_name} has gone to ${people(d.handed)}.`,
    link: (s) => `/campaigns/${s.campaign_id}`,
    suite: true,
  }),
  "growth.email.bounced": entry({
    group: "email",
    v: 1,
    kinds: "webhook",
    volume: "medium",
    person: "yes",
    subject: { campaign_id: id("cmp").nullable(), journey_id: id("jny").nullable() },
    data: { hard: z.boolean(), campaign_name: name.nullable(), journey_name: name.nullable() },
    example: { subject: { campaign_id: "cmp_Rk8Wq2Zn5Lp3", journey_id: null }, data: { hard: true, campaign_name: "November trade offers", journey_name: null } },
    line: (d, who) => `${someone(who)} did not get an email from ${d.campaign_name ?? d.journey_name ?? "a send"}: it bounced${d.hard ? "" : " for now"}.`,
    link: (s) => (s.campaign_id ? `/campaigns/${s.campaign_id}` : s.journey_id ? `/journeys/${s.journey_id}` : "/campaigns"),
  }),
  "growth.email.complained": entry({
    group: "email",
    v: 1,
    kinds: "all",
    volume: "low",
    person: "yes",
    subject: { campaign_id: id("cmp").nullable(), journey_id: id("jny").nullable() },
    data: { campaign_name: name.nullable(), journey_name: name.nullable() },
    example: { subject: { campaign_id: "cmp_Rk8Wq2Zn5Lp3", journey_id: null }, data: { campaign_name: "November trade offers", journey_name: null } },
    line: (d, who) => `${someone(who)} marked an email from ${d.campaign_name ?? d.journey_name ?? "a send"} as spam.`,
    link: (s) => (s.campaign_id ? `/campaigns/${s.campaign_id}` : s.journey_id ? `/journeys/${s.journey_id}` : "/campaigns"),
  }),
  "growth.email.clicked": entry({
    group: "email",
    v: 1,
    kinds: "webhook",
    volume: "high",
    person: "yes",
    subject: { campaign_id: id("cmp"), link_id: z.string().min(1).max(80) },
    data: { campaign_name: name, url: z.string().url().max(2000).nullable() },
    example: { subject: { campaign_id: "cmp_Rk8Wq2Zn5Lp3", link_id: "lnk_3" }, data: { campaign_name: "November trade offers", url: "https://larkmoor-supply.example/offers/november" } },
    line: (d, who) => `${someone(who)} clicked a link in ${d.campaign_name}.`,
    link: (s) => `/campaigns/${s.campaign_id}`,
  }),
  "growth.journey.entered": entry({
    group: "journeys",
    v: 1,
    kinds: "webhook",
    volume: "medium",
    person: "yes",
    subject: { journey_id: id("jny"), enrolment_id: id("jen") },
    data: { journey_name: name },
    example: { subject: { journey_id: "jny_Vt6Kp2Qm9Rz4", enrolment_id: "jen_Bx3Nq7Lw2Tk8" }, data: { journey_name: "New trade accounts" } },
    line: (d, who) => `${someone(who)} entered ${d.journey_name}.`,
    link: (s) => `/journeys/${s.journey_id}?people=all`,
  }),
  "growth.journey.finished": entry({
    group: "journeys",
    v: 1,
    kinds: "all",
    volume: "medium",
    person: "yes",
    subject: { journey_id: id("jny"), enrolment_id: id("jen") },
    data: { journey_name: name, reason: z.enum(["finished", "goal"]) },
    example: { subject: { journey_id: "jny_Vt6Kp2Qm9Rz4", enrolment_id: "jen_Bx3Nq7Lw2Tk8" }, data: { journey_name: "New trade accounts", reason: "goal" } },
    line: (d, who) => (d.reason === "goal" ? `${someone(who)} reached the goal of ${d.journey_name}.` : `${someone(who)} finished ${d.journey_name}.`),
    link: (s) => `/journeys/${s.journey_id}?people=all`,
  }),
  "growth.post.published": entry({
    group: "publishing",
    v: 1,
    kinds: "all",
    volume: "low",
    person: "no",
    subject: { post_id: id("pst") },
    data: { networks: z.array(z.object({ network: z.string().regex(/^[a-z_]{1,32}$/), name: name, url: z.string().url().max(2000).nullable() }).strict()).min(1).max(30) },
    example: {
      subject: { post_id: "pst_Kq4Zr8Wn2Lx6" },
      data: {
        networks: [
          { network: "linkedin", name: "LinkedIn", url: "https://www.linkedin.com/feed/update/urn:li:share:7271001" },
          { network: "bluesky", name: "Bluesky", url: "https://bsky.app/profile/larkmoor.example/post/3lbx7" },
        ],
      },
    },
    line: (d) => `A post went out on ${listOf(d.networks.map((n) => n.name))}.`,
    link: (s) => `/posts/${s.post_id}`,
    suite: true,
  }),
  "growth.page.published": entry({
    group: "publishing",
    v: 1,
    kinds: "all",
    volume: "low",
    person: "no",
    subject: { page_id: id("pag"), version_id: id("pgv") },
    data: { page_name: name, version: z.number().int().min(1), url: z.string().url().max(2000).nullable() },
    example: { subject: { page_id: "pag_Hn5Rq2Wk8Lz3", version_id: "pgv_Tm9Xc4Bq7Nr2" }, data: { page_name: "Spring open day", version: 3, url: "https://larkmoor-supply.example/p/spring-open-day" } },
    line: (d) => `${d.page_name} was published (version ${d.version}).`,
    link: (s) => `/pages/${s.page_id}`,
  }),
  "growth.blog_post.published": entry({
    group: "publishing",
    v: 1,
    kinds: "all",
    volume: "low",
    person: "no",
    subject: { blog_post_id: id("bpo"), version: z.number().int().min(1) },
    data: { title: name, url: z.string().url().max(2000).nullable(), scheduled: z.boolean() },
    example: { subject: { blog_post_id: "bpo_Wz3Kq8Ln2Rt6", version: 1 }, data: { title: "Keeping stock cold through a heatwave", url: "https://larkmoor-supply.example/blog/heatwave", scheduled: false } },
    line: (d) => `${d.title} went live on the blog.`,
    link: (s) => `/blog/${s.blog_post_id}`,
  }),
  "growth.survey.answered": entry({
    group: "feedback",
    v: 1,
    kinds: "all",
    volume: "medium",
    person: "yes",
    // On the survey's link or the company's site: by a person it knows (`swa_`).
    subject: { survey_id: id("svy"), answer_id: z.union([id("ans"), id("swa")]) },
    data: { survey_name: name, kind: z.enum(["recommend", "rating"]), score: z.number().int().min(0).max(10), out_of: z.number().int().min(1).max(10) },
    example: { subject: { survey_id: "svy_Gk2Wq9Ln4Tz7", answer_id: "ans_Rb6Xm3Kp8Wq2" }, data: { survey_name: "After your order", kind: "recommend", score: 9, out_of: 10 } },
    line: (d, who) => `${someone(who)} answered ${d.survey_name}: ${d.score} out of ${d.out_of}.`,
    link: () => "/reviews",
  }),
  "growth.testimonial.agreed": entry({
    group: "feedback",
    v: 1,
    kinds: "all",
    volume: "low",
    person: "no",
    subject: { testimonial_id: id("tsm") },
    data: { via: z.enum(["link", "survey", "corsac"]) },
    example: { subject: { testimonial_id: "tsm_Lx8Qn3Wk2Rz5" }, data: { via: "link" } },
    line: () => "A customer agreed to their testimonial being used.",
    link: (s) => `/reviews/testimonials/${s.testimonial_id}`,
  }),
  // Emitted once, at the one place it happens, never with a message's words.
  "growth.outreach.enrolled": entry({
    group: "outreach",
    v: 1,
    kinds: "webhook",
    volume: "medium",
    person: "yes",
    subject: { sequence_id: id("seq"), enrolment_id: id("enr") },
    data: { sequence_name: name, via: z.enum(["screen", "tool", "rule", "journey", "handover"]) },
    example: { subject: { sequence_id: "seq_Hq4Tn8Wr2Lx6", enrolment_id: "enr_Kp7Zm3Qw9Rt2" }, data: { sequence_name: "New site openings", via: "screen" } },
    line: (d, who) => `${someone(who)} started on the outreach sequence ${d.sequence_name}.`,
    link: (s) => `/outreach/${s.sequence_id}`,
  }),
  "growth.outreach.sent": entry({
    group: "outreach",
    v: 1,
    kinds: "webhook",
    volume: "medium",
    person: "yes",
    subject: { sequence_id: id("seq"), enrolment_id: id("enr") },
    data: { sequence_name: name, step: z.number().int().min(1).max(100) },
    example: { subject: { sequence_id: "seq_Hq4Tn8Wr2Lx6", enrolment_id: "enr_Kp7Zm3Qw9Rt2" }, data: { sequence_name: "New site openings", step: 1 } },
    line: (d, who) => `${someone(who)} was sent step ${d.step} of ${d.sequence_name}.`,
    link: (s) => `/outreach/${s.sequence_id}`,
  }),
  "growth.outreach.replied": entry({
    group: "outreach",
    v: 1,
    kinds: "all",
    volume: "low",
    person: "yes",
    subject: { sequence_id: id("seq"), enrolment_id: id("enr") },
    data: { sequence_name: name, label: z.enum(["interested", "not_now", "wrong_person", "left_alone", "other"]).nullable() },
    example: { subject: { sequence_id: "seq_Hq4Tn8Wr2Lx6", enrolment_id: "enr_Kp7Zm3Qw9Rt2" }, data: { sequence_name: "New site openings", label: null } },
    line: (d, who) => `${someone(who)} replied to ${d.sequence_name}. The reply waits in the Inbox.`,
    link: (s) => `/outreach/${s.sequence_id}`,
    suite: true,
  }),
  "growth.outreach.stopped": entry({
    group: "outreach",
    v: 1,
    kinds: "webhook",
    volume: "medium",
    person: "yes",
    subject: { sequence_id: id("seq"), enrolment_id: id("enr") },
    data: {
      sequence_name: name,
      reason: z.enum(["replied", "booked", "opted_out", "suppressed", "bounced", "company_replied", "in_deal", "removed", "left_out", "fennec_gone", "mailbox_removed", "asked_once_no_answer", "rule", "person", "talked"]),
    },
    example: { subject: { sequence_id: "seq_Hq4Tn8Wr2Lx6", enrolment_id: "enr_Kp7Zm3Qw9Rt2" }, data: { sequence_name: "New site openings", reason: "booked" } },
    line: (d, who) => `${someone(who)} stopped receiving ${d.sequence_name} (${d.reason.replace(/_/g, " ")}).`,
    link: (s) => `/outreach/${s.sequence_id}`,
  }),
} as const;

export type EventType = keyof typeof CATALOGUE;
export type SubjectOf<T extends EventType> = z.infer<(typeof CATALOGUE)[T]["subjectSchema"]>;
export type DataOf<T extends EventType> = z.infer<(typeof CATALOGUE)[T]["dataSchema"]>;

export const EVENT_TYPES = Object.keys(CATALOGUE) as EventType[];

export const isEventType = (v: unknown): v is EventType => typeof v === "string" && Object.hasOwn(CATALOGUE, v);

export const wordsOf = (type: EventType) => EVENT_WORDS[type]!;

/** A channel takes only the types every kind may. */
export const takes = (kind: "slack" | "teams" | "webhook", type: EventType): boolean => kind === "webhook" || CATALOGUE[type].kinds === "all";

function listOf(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
