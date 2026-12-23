import { HEAD } from "@/lib/brand/head";

/** At most 2,400 characters. Detail that is not a rule belongs in the description of the tool it is about. */
export const CORE_GUIDE = [
  `${HEAD.name} is the suite's marketing app. Contacts are the people it mails; the staff who sign in are members.`,
  "Call whoami first (member: can use it; manager: can manage it), then get_audience_summary. Each area's list_*",
  "tool gives the ids its other tools take: list_contacts (contact_id), list_topics, list_segments, list_forms,",
  "list_templates, list_senders, list_campaigns. A sign-up form is a file in foxden_shell: /swift/forms/README.md.",
  "",
  "Rules that always hold:",
  "- A contact is mailed on a topic only while subscribed as the topic's rule allows, and never while on the",
  "  do-not-mail list; get_contact says why not. A subscribe never undoes a reader's own unsubscribe; pass note to say",
  "  how they agreed. import_contacts needs source_statement and consent_confirmed and subscribes nobody who left.",
  "- Segment rules are a JSON tree (list_segment_fields); preview_segment counts without saving.",
  "- Pages, posts, emails and templates are files in foxden_shell: /swift/pages, blog, emails, templates, each with a",
  "  README.md. A write saves a draft, never sends or publishes. render_email shows an email with findings.",
  "- A campaign in these tools is one email (screens say email; a campaign on screen is a plan, list_plans):",
  "  write its file (or create_campaign, then its file); check_campaign says what stops it. send_campaign and",
  "  schedule_campaign take get_campaign's fingerprint. Opens are 'at least'; clicks a mail scanner likely made are",
  "  counted apart.",
  "- Anything a tool asks to send or publish waits for a person while the hold is on (get_agent_hold), on anyone's",
  "  connection: the call answers that it waits, list_waiting shows it, and a person releases it or sends it back",
  "  with a reason the asker can read. A change sends an ask back to draft. Stopping is never held: anyone may pause",
  "  a send; while the hold is on a person resumes it, on its page.",
  "- A manager's: sending or cancelling a campaign, picking a test's winner, who a topic reaches, archiving, lifting a",
  "  do-not-mail entry, erasing, exporting, members, the company's details, domains, senders, limits, the activity log",
  "  and updates. A setting Foxden Admin manages is refused with its page.",
  "- Test mail goes only to you. A file is a foxden-file:<id> handle.",
  "- Linked to Fennec (get_fennec_link), its contacts are managed there and being mirrored subscribes nobody; only",
  "  what means stop all mail reaches Fennec's do not email.",
  "- No tool returns a link's token, a sign-up's evidence, a password, a key or a secret. A tool that sends or",
  "  destroys takes confirm: repeat its id.",
].join("\n");

export const CORE_TITLE = "the audience (contacts, segments, topics, consent, do-not-mail, imports, subscribe forms), campaigns, sending, email templates, who uses it, and its settings";
