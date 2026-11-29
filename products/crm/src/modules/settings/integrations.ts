import { AI_OFF_WORDS } from "@codefox/shared/ai/mode.ts";
import { OPTIONAL_MODULES, aiMode, centralDirectoryConfig, disabledModuleNames, env, features, microsoftApplicationMail, peopleManagedBy } from "@/config/env";
import { signInDoors } from "@/modules/auth/sign-in-doors";

/**
 * What this instance is plugged into, and what it would take to plug it into
 * the rest.
 *
 * Fennec has had ~25 `features.*` predicates since long before this file — each
 * one deciding whether some integration is configured, each one correct, and
 * none of them readable from outside the process. The UI already asks them
 * (`/leads/prospect` is a 404 without a Lusha key), so the instance knew the
 * answer; there was simply no way to ask it.
 *
 * That gap is the one Anselm named as the whole point: "which CRMs are
 * configurable via MCP? I can't think of one — and this is the core of what
 * we're doing." Configuring an instance by conversation needs two questions
 * answered, and `list_settings` only answered the first:
 *
 *   1. what values can I change            -> `settings/registry.ts`
 *   2. what is this instance connected to, -> here
 *      and what turns the rest on
 *
 * `variables` is the load-bearing field. "Lusha: off" is a fact an agent can do
 * nothing with; "Lusha: off, set LUSHA_API_KEY" is an instruction. Every entry
 * names the variables that turn it on, so the answer to "set this client up" is
 * a list of lines for their env file rather than a reading of this source.
 *
 * These are NOT settable from here, and deliberately so. They are credentials
 * and origins: they belong in the environment file with the database URL and
 * the session secret, not in a table any admin session could rewrite. What
 * changes is that an agent can now see the whole shape of the instance and say
 * precisely what is missing.
 */
interface Integration {
  /** Stable id — also the key an agent refers to it by. */
  id: string;
  label: string;
  /** What the instance gains when it is on, in one sentence. */
  enables: string;
  /** The environment variables that turn it on. All of them are needed. */
  variables: string[];
  /** Whether this instance has them. */
  configured: boolean;
  /** MCP tools that exist only while it is configured — or, for a tool listed
   *  under several integrations, while any one of them is. */
  tools: readonly string[];
  /** What it is for ("Sign-in", "E-signature"): rows are listed by it, a Codefox suite product first. */
  capability: string;
  /** A Codefox suite product (Admin, Arctic, Corsac, Pulse). */
  suite: boolean;
  /** For a suite product, the way to get the same with a tool of your own, or null when Fennec has none. */
  alternative: string | null;
}

/**
 * What each row is for. Rows are listed by capability in the order the first
 * of each appears below, and within one a Codefox suite product comes first
 * (product direction: integrations stay configurable, the suite is the
 * one offered first).
 */
const CAPABILITY: Record<string, string> = {
  google_sso: "Sign-in",
  entra_sso: "Sign-in",
  codefox_sso: "Sign-in",
  google: "Mail and calendar",
  microsoft: "Mail and calendar",
  google_engagement: "Mail and calendar",
  microsoft_engagement: "Mail and calendar",
  microsoft_application_mail: "Mail and calendar",
  lusha: "Enrichment",
  outbound_agents: "Outbound agents",
  cloudtalk_webhook: "Calls",
  cloudtalk_call: "Calls",
  call_transcription: "Calls",
  call_signal_extraction: "Calls",
  llm_gateway: "AI",
  email: "Email",
  web_push: "Notifications",
  website_webhook: "Lead capture",
  arctic_webhook: "Meetings",
  corsac: "E-signature",
  corsac_activity: "E-signature",
  corsac_paper: "E-signature",
  pulse_handoff: "Delivery",
  bug_reports: "Bug reports",
  acquisition_worker: "Prospecting",
};

/**
 * The Codefox suite products, each with the way to the same thing through a
 * tool of your own where Fennec already accepts one (a documented contract or
 * webhook), else null.
 */
const SUITE_ALTERNATIVE: Record<string, string | null> = {
  codefox_sso: "Or your own identity provider: Google sign-in (google_sso) or Microsoft Entra ID (entra_sso).",
  llm_gateway: null,
  arctic_webhook:
    "Or your own meeting recorder: it posts the suite's signed meeting.enhanced event (@codefox/shared/contracts) to /api/webhooks/arctic with ARCTIC_WEBHOOK_SECRET.",
  corsac:
    "Or your own e-signature tool: it posts the suite's signed document.completed event (@codefox/shared/contracts) to /api/webhooks/corsac with CORSAC_WEBHOOK_SECRET.",
  corsac_activity: null,
  corsac_paper: null,
  pulse_handoff:
    "Or your own delivery tool: it receives the same signed opportunity events (src/modules/pulse/contract.ts) at PULSE_HANDOFF_URL.",
  bug_reports: null,
};

/**
 * The rows that are facts of the whole server rather than Fennec's own integrations: every Codefox suite row above
 * (Admin's sign-in and AI, and the links to Arctic, Corsac and Pulse), sign-in with Google or Microsoft, and
 * outbound mail. They are set up once for every product, so with Codefox Admin connected Settings leaves them to
 * Admin's Server page (a setting has one home) and lists only what is Fennec's own. `describe_instance` and a
 * Fennec running alone list every row.
 */
const SERVER_FACTS: ReadonlySet<string> = new Set([...Object.keys(SUITE_ALTERNATIVE), "google_sso", "entra_sso", "email"]);

export const isServerFact = (integrationId: string): boolean => SERVER_FACTS.has(integrationId);

/**
 * Rows for Codefox's own Pulse, which is not part of the Foxden suite a customer installs. Settings draws them only
 * where they are already on; `describe_instance` keeps every row.
 */
export const NOT_IN_THE_SUITE: ReadonlySet<string> = new Set(["pulse_handoff", "bug_reports"]);

/**
 * Which row Settings, Integrations draws for Google Workspace. The Connect card only when its button works: a box
 * installed with no Google client still runs GOOGLE_PROVIDER=google (the manifest's fixed row), and a Connect
 * button there led to a bare JSON refusal from /api/integrations/google/connect.
 */
export function googleSettingsRow(): "off" | "signInOnly" | "connect" {
  if (env().GOOGLE_PROVIDER !== "off" && features.googleSignInOnly()) return "signInOnly";
  return features.google() ? "connect" : "off";
}

/**
 * A stage proposal is raised by a signed SOW, and only two parts of Corsac can
 * report one: the completion rail (`corsac`) and the paper sync (`corsac_paper`).
 * The activity webhook sees opens and signers, never a sealed SOW. So the two
 * tools that read and decide proposals are listed under both of those rows,
 * and a tool listed under several integrations stays while any one of them is on.
 */
const STAGE_PROPOSAL_TOOLS = ["list_stage_proposals", "resolve_stage_proposal"] as const;

/** The caller's own mailbox (the record pages' mail panel and the Connect row), for Gmail and Outlook alike. */
const MAILBOX_TOOLS = [
  "get_mailbox_connection",
  "connect_mailbox",
  "list_mailbox_messages",
  "list_mailbox_events",
  "get_mailbox_signals",
  "log_mailbox_message",
  // Settings, Synced email's Retract, over what the mailbox sync wrote.
  "retract_synced_emails",
] as const;

/**
 * Tools that only make sense when their integration is configured.
 *
 * The same shape and the same reasoning as `MODULE_TOOLS` in `mcp/server.ts`:
 * an agent's tool list should describe the instance in front of it, not the
 * product's full catalogue. A tool here is one that can do nothing at all
 * without its credential — `enrich_contact` has no Lusha to ask.
 *
 * Deliberately absent, having been checked one at a time:
 *   - `call_activity`, `get_call`, `update_call`, `delete_call` read and write
 *     call records that exist whether or not CloudTalk put them there; a rep
 *     logging a call by hand needs all four.
 *   - `lookup_by_linkedin`, `capture_from_linkedin`,
 *     `capture_company_from_linkedin` are the browser extension's path into
 *     the CRM and never touch Lusha.
 *   - `signature_to_kickoff` also measures deals won by hand and the kickoff
 *     tasks a rule raises for every win, and both exist without Corsac.
 * Hiding a tool that still works is worse than showing one that fails, so the
 * bar for this table is "does nothing without the credential".
 */
export const INTEGRATION_TOOLS: Record<string, readonly string[]> = {
  lusha: [
    "enrich_contact",
    "enrich_company",
    "bulk_enrich_contacts",
    "lusha_credit_usage",
    "prospect_search",
    "prospect_import",
    "lusha_person_lookup",
  ],
  cloudtalk_call: ["start_call", "set_my_cloudtalk_agent"],
  // The agent id ties the calls CloudTalk reports to a person, so it is under both CloudTalk rows.
  cloudtalk_webhook: ["set_my_cloudtalk_agent"],
  corsac_paper: [
    "describe_paper_template",
    "list_deal_paper",
    "prepare_deal_paper",
    "preview_paper_subject",
    "send_deal_paper",
    "set_deal_paper_subject",
    ...STAGE_PROPOSAL_TOOLS,
  ],
  google: ["list_synced_emails", "disconnect_google", "fill_contact_photos", ...MAILBOX_TOOLS],
  // `list_synced_emails`, `fill_contact_photos` and the mailbox tools are under both rows, so each stays while either is on.
  microsoft: ["list_synced_emails", "disconnect_microsoft", "fill_contact_photos", ...MAILBOX_TOOLS],
  web_push: ["push_reach"],
  corsac_activity: ["list_document_views", "document_view_outcomes"],
  corsac: STAGE_PROPOSAL_TOOLS,
  // `list_meetings` reads only what Arctic's webhook delivered, and the other
  // two act on an Arctic meeting by its id.
  arctic_webhook: ["list_meetings", "create_lead_from_meeting", "delete_meeting"],
  // The stage it marks does nothing while Pulse is unconfigured
  // (`isHandoffStage` in deals/service.ts).
  pulse_handoff: ["set_pipeline_pulse_handoff_stage"],
  // Both talk to the channel. `agent_reads` is not here: it reads what the
  // agents wrote in Fennec, which is there whether or not Slack is.
  outbound_agents: ["outbound_agent_posts", "send_agent_feedback"],
  // The rail's Report a bug, which needs the intake's address and secret.
  bug_reports: ["report_bug"],
};

/** Every integration, with whether this instance has it. */
export function listIntegrations(): Integration[] {
  // The doors, not the credentials: under CODEFOX_AUTH_ISSUER the Google and
  // Microsoft rows are off with every variable set, and the sentence says why
  // — the same shape as `acquisition_worker` below.
  const doors = signInDoors();
  const application = microsoftApplicationMail();
  const rows: Omit<Integration, "tools" | "capability" | "suite" | "alternative">[] = [
    {
      id: "google_sso",
      label: "Google sign-in",
      enables:
        "Signing in with Google: a verified account on a domain in ALLOWED_EMAIL_DOMAINS joins as a " +
        "member without an invitation (a public mail domain never counts), and off those domains invited " +
        "people, existing members and the first owner sign in at their own address only from a Google " +
        "Workspace account or a Gmail address. Off while CODEFOX_AUTH_ISSUER is set: sign-in then goes " +
        "through Foxden Admin, which offers Google itself.",
      // On with the client pair and the real provider (FNC-95). The provider is
      // inferred from the pair when unset, but a value written down wins, and
      // `mock` (a development box's) signs nobody in, so it is named, with the
      // value it needs. The domains turn nothing on, so like CORSAC_ORIGIN
      // they are in the sentence rather than here: Settings tells a person a row
      // is on once all of its variables are set.
      variables: ["GOOGLE_PROVIDER=google", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
      configured: doors.google,
    },
    {
      id: "entra_sso",
      label: "Microsoft Entra ID sign-in",
      enables:
        "Signing in with a Microsoft work account, on Google's terms: a verified account in a directory " +
        "ENTRA_ALLOWED_TENANTS lists (optional), or on an ALLOWED_EMAIL_DOMAINS domain, becomes a member on " +
        "first sign-in; any other verified account signs in only as an existing member, an invited person " +
        "or the first owner. With Microsoft 365 on, the first sign-in also connects that person's Outlook. " +
        "Off while CODEFOX_AUTH_ISSUER is set: sign-in then goes through Foxden Admin, which offers " +
        "Microsoft itself.",
      // The client pair alone turns it on, as Google's does; the tenant list
      // only widens who joins, so it is in the sentence rather than here.
      variables: ["ENTRA_CLIENT_ID", "ENTRA_CLIENT_SECRET"],
      configured: doors.entra,
    },
    {
      id: "codefox_sso",
      label: "Foxden Admin sign-in",
      enables:
        "Delegated sign-in through the suite console. While it is set, Fennec's own Google and Microsoft " +
        "sign-in are off (Admin offers both and checks the grant); the password form stays as the " +
        "break-glass door, the Google client pair still runs Google Workspace (Gmail, Calendar), and the " +
        "Entra registration still runs Microsoft 365 (Outlook mail and calendar).",
      // `CODEFOX_AUTH_ISSUER`, and only that. The three named here before were
      // one variable that belongs to the access feed and two that do not exist
      // in Fennec's schema at all — the client id is fixed as "fennec" and
      // there is no secret, because the flow is PKCE. An agent told to set
      // those three would have set nothing and reported success.
      variables: ["CODEFOX_AUTH_ISSUER"],
      configured: features.codefoxSso(),
    },
    {
      id: "google",
      label: "Google Workspace",
      // `mock` counts as configured, because the Gmail and Calendar panels do
      // work under it, on mail nobody sent. So the sentence is what says so.
      // GOOGLE_SIGNIN_ONLY ships blank, which is false, so it is pinned at the
      // value this row needs, and the sentence says what its other value buys.
      enables:
        (env().GOOGLE_PROVIDER === "mock"
          ? "Sample data only (GOOGLE_PROVIDER=mock): Gmail and Calendar items invented around the CRM's own contacts, never read from Google. GOOGLE_PROVIDER=google with the client pair turns on the real Gmail import, Calendar and People photos."
          : "Gmail import onto contact timelines, Calendar, and People photos.") +
        // Under Codefox Admin Fennec has no Google sign-in of its own to keep
        // (the google_sso row says why), so the flag only turns this row off.
        (doors.codefox
          ? " GOOGLE_SIGNIN_ONLY=true turns it off; sign-in goes through Foxden Admin either way."
          : " GOOGLE_SIGNIN_ONLY=true turns it off and keeps Google sign-in, which then asks nobody for mailbox or calendar access and reads none."),
      variables: ["GOOGLE_PROVIDER=google", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_SIGNIN_ONLY=false"],
      configured: features.google(),
    },
    {
      id: "microsoft",
      label: "Microsoft 365",
      // The sign-in registration (entra_sso) with a second redirect URI and
      // delegated Mail.Read, Calendars.Read and User.ReadBasic.All; `mock` counts, as Google's does.
      enables:
        env().MICROSOFT_PROVIDER === "mock"
          ? "Sample data only (MICROSOFT_PROVIDER=mock): Outlook mail and calendar items invented around the CRM's own contacts, never read from Microsoft. MICROSOFT_PROVIDER=microsoft with the Entra app registration turns on the real Outlook sync."
          : "Outlook mail and calendar onto contact timelines, the record panel's meetings, mail import and warmth, and calendar-driven lead stages, read-only through Microsoft Graph with each person's own consent, asked straight after their first Microsoft sign-in or from Settings → Integrations. The Entra app registration sign-in uses, plus the redirect URI /api/integrations/microsoft/callback and the delegated permissions Mail.Read, Calendars.Read and User.ReadBasic.All (directory photos). ENTRA_ALLOWED_TENANTS, when set, limits which directories' mailboxes connect; MICROSOFT_PROVIDER=off keeps Microsoft sign-in alone.",
      variables: ["MICROSOFT_PROVIDER=microsoft", "ENTRA_CLIENT_ID", "ENTRA_CLIENT_SECRET"],
      configured: features.microsoft(),
    },
    {
      // Its own row, because the service account is a credential of its own:
      // it reads every team mailbox with no OAuth client, and the row above
      // lists only what that row needs. Mock counts, as it does above.
      id: "google_engagement",
      label: "Team mailbox engagement",
      enables:
        env().GOOGLE_PROVIDER === "mock"
          ? "Sample data only (GOOGLE_PROVIDER=mock): nightly per-company engagement invented around the CRM's own contacts, never read from Google. GOOGLE_PROVIDER=google with GOOGLE_SA_KEY_BASE64 turns on the real rollup."
          : "Nightly per-company aggregates of the team's mail for Reports → Engagement, read through a Google service account with domain-wide delegation from every active user's mailbox, or only the ones ENGAGEMENT_MAILBOXES lists. Only the counts are stored.",
      variables: ["GOOGLE_PROVIDER=google", "GOOGLE_SA_KEY_BASE64", "GOOGLE_SIGNIN_ONLY=false"],
      configured: features.googleEngagement(),
    },
    {
      // No credential of its own: it reads each mailbox on its owner's consent,
      // so the variables are the Microsoft 365 row's.
      id: "microsoft_engagement",
      label: "Team mailbox engagement (Microsoft 365)",
      enables:
        env().MICROSOFT_PROVIDER === "mock"
          ? "Sample data only (MICROSOFT_PROVIDER=mock): nightly per-company engagement invented around the CRM's own contacts, never read from Microsoft. MICROSOFT_PROVIDER=microsoft with the Entra app registration turns on the real rollup."
          : "Nightly per-company aggregates of the team's mail for Reports → Engagement, read from each person who connected Microsoft 365, or only the ones ENGAGEMENT_MAILBOXES names." +
            (application.state === "on" ? " A named mailbox nobody connected is read as the app: see the next row." : " A mailbox nobody connected is not counted."),
      variables: ["MICROSOFT_PROVIDER=microsoft", "ENTRA_CLIENT_ID", "ENTRA_CLIENT_SECRET"],
      configured: features.microsoftEngagement(),
    },
    {
      // Its own row, as the service account's is: an application permission
      // reaches past each person's consent, so an operator should see it stated.
      id: "microsoft_application_mail",
      label: "Team mailbox engagement (Microsoft 365, read as the app)",
      enables:
        application.state === "on"
          ? `On: each night the mailboxes ENGAGEMENT_MAILBOXES names (${application.mailboxes.length}) are read for Reports → Engagement through an application permission, with no person's consent. A mailbox its owner connected is read once, on that consent. Only the counts are stored.`
          : application.state === "misconfigured"
            ? `Not working: ${application.problem} Nothing is read as the app until this is fixed.`
            : "Off. Turned on, the mailboxes ENGAGEMENT_MAILBOXES names are counted in Reports → Engagement without their owners connecting, through an application permission a tenant administrator grants. Only named mailboxes are read, never the whole directory. It needs exactly one directory: MICROSOFT_TENANT, or a single ENTRA_ALLOWED_TENANTS entry.",
      // The one directory is MICROSOFT_TENANT or a lone tenant-list entry, either of the
      // two, so neither is named as required here; the sentence and the
      // misconfigured state (`microsoftApplicationMail`) say which is missing.
      variables: ["MICROSOFT_APPLICATION_MAIL=true", "ENGAGEMENT_MAILBOXES", "MICROSOFT_PROVIDER=microsoft", "ENTRA_CLIENT_ID", "ENTRA_CLIENT_SECRET"],
      configured: application.state === "on",
    },
    {
      id: "lusha",
      label: "Lusha enrichment",
      enables: "Filling a contact's missing phone, email, job title and company from Lusha, and prospect search.",
      variables: ["LUSHA_API_KEY"],
      configured: features.lusha(),
    },
    {
      id: "outbound_agents",
      label: "Slack: outbound agents",
      enables:
        "Reading the Slack channel the outbound sales agents post in (their nightly summaries, readouts, " +
        "pre-sit pages and replies), and a Feedback to the agent button on each lead that posts there under " +
        "the bot with the sender's name. What the agents wrote in Fennec itself is readable without it.",
      variables: ["SLACK_BOT_TOKEN", "OUTBOUND_SLACK_CHANNEL"],
      configured: features.outboundAgents(),
    },
    {
      id: "cloudtalk_webhook",
      label: "CloudTalk call logging",
      enables: "Calls logged onto the timeline automatically as CloudTalk reports them.",
      variables: ["CLOUDTALK_WEBHOOK_TOKEN"],
      configured: features.cloudtalkWebhook(),
    },
    {
      id: "cloudtalk_call",
      label: "CloudTalk click-to-call",
      enables:
        "Dialling a contact from the CRM through the Make Call API. Off, an instance with CloudTalk call logging falls back to a ct+tel: desktop link; with no CloudTalk at all, phone numbers get no call button (the Call-now card a document-view pop-up opens dials through the phone's own tel: link).",
      variables: ["CLOUDTALK_API_KEY_ID", "CLOUDTALK_API_SECRET"],
      configured: features.cloudtalkCall(),
    },
    {
      // Through Codefox Admin's `transcribe` tier, which chooses the model;
      // the only route there is.
      id: "call_transcription",
      label: "Call transcription",
      enables:
        "Transcribing call recordings onto each call, through Foxden Admin's AI gateway, which chooses the model." +
        (features.llmGateway() ? "" : ` Off now: ${AI_OFF_WORDS}.`),
      variables: ["CALL_TRANSCRIPTION=true", "CODEFOX_AUTH_ORIGIN", "CODEFOX_AUTH_FEED_SECRET"],
      configured: features.callTranscription(),
    },
    // The suite's one AI rule: Codefox Admin's gateway, or off, and the row
    // says how to turn it on.
    {
      id: "llm_gateway",
      label: "AI through Foxden Admin",
      enables:
        "Deal predictions, forecasts, AI narratives, the copilot, AI call notes and agreement subjects, through Foxden " +
        "Admin's AI gateway by tier: Admin chooses the models and holds the keys, limits and prices." +
        (aiMode() === "off" ? ` AI is off now: ${AI_OFF_WORDS}.` : ""),
      variables: ["CODEFOX_AUTH_ORIGIN", "CODEFOX_AUTH_FEED_SECRET"],
      configured: features.llmGateway(),
    },
    {
      // Its own switch: a transcript alone writes no notes. The transcription
      // row used to promise them, so an agent asked for AI notes set the STT key
      // and the notes never came. No STT key here, because CloudTalk's own
      // transcript feeds this too; the flag is pinned to the value it needs,
      // since it ships as `false`. The model is the AI row's, so its
      // variables are not listed: the sentence names it.
      id: "call_signal_extraction",
      label: "AI call notes",
      enables:
        "AI notes and deal signals from each connected call's transcript (one model call per call). Also needs AI " +
        "through Foxden Admin (llm_gateway).",
      variables: ["CALL_SIGNAL_EXTRACTION=true"],
      configured: features.callSignalExtraction(),
    },
    {
      id: "email",
      label: "Outbound email",
      // Not the morning digest: that is a push, in the row below. Each mail is
      // named only where this instance can send it, as the working hours are.
      enables:
        `${new Intl.ListFormat("en-GB").format([
          features.module("sequences") ? "Sequence and automation emails" : "Automation emails",
          ...(features.module("partners") ? ["partner-portal invitations", "referral alerts"] : []),
          // Corsac reports the open; only paper Fennec drew sends one.
          ...(features.corsacActivity() && features.corsacPaper() ? ["document-open emails (document_open_email)"] : []),
        ])} actually leaving the box, from each brand's sender address (update_brand, or Settings → Workspace) on a domain verified in Resend. A brand with no sender address sends as the box's EMAIL_FROM, else as no-reply@ this instance's host, whose domain must then be verified too. RESEND_WEBHOOK_SECRET adds delivery, open, click and bounce tracking and the email_* automation triggers. Or, with RESEND_API_KEY blank, SMTP_URL sends through your own mail server (smtp://user:password@host:587), without that tracking.`,
      variables: ["RESEND_API_KEY"],
      configured: features.email(),
    },
    {
      id: "web_push",
      label: "Web push",
      enables:
        "Browser pop-ups: task reminders and the morning digest, plus alerts such as new leads, referrals, missed calls and document views. Each person must also allow notifications in their browser.",
      variables: ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY"],
      configured: features.push(),
    },
    {
      id: "website_webhook",
      label: "Website lead capture",
      enables: features.module("partners")
        ? "The marketing site's contact form arriving as a lead, and the partner portal's Upload a lead: every partner upload arrives through this webhook, so without it the portal offers no such page."
        : "The marketing site's contact form arriving as a lead.",
      variables: ["WEBSITE_WEBHOOK_SECRET"],
      configured: features.websiteWebhook(),
    },
    {
      id: "arctic_webhook",
      label: "Arctic meetings",
      enables: "Finished meetings arriving on the timeline from Arctic.",
      variables: ["ARCTIC_WEBHOOK_SECRET"],
      configured: features.arcticWebhook(),
    },
    {
      id: "corsac",
      label: "Corsac Sign",
      // The secret alone turns this on, so it alone is listed: Settings tells a
      // person a row is on once all of its variables are set. The pin only
      // decides whether the signed PDF can be opened, which the sentence says.
      enables:
        "Signature completions arriving as deal events. Opening the signed PDF from the deal also needs CORSAC_ORIGIN, which CODEFOX_APEX fills in as sign.<apex>.",
      variables: ["CORSAC_WEBHOOK_SECRET"],
      configured: features.corsac(),
    },
    {
      id: "corsac_activity",
      label: "Corsac document activity",
      enables:
        "A signer opening or signing a document arriving on the deal's timeline the moment it happens (on Fennec's own agreements, a signature also says when it now waits for our countersignature), and, once switched on in Settings, an open buzzing the deal owner's phone.",
      variables: ["CORSAC_ACTIVITY_WEBHOOK_SECRET"],
      configured: features.corsacActivity(),
    },
    {
      id: "corsac_paper",
      label: "Corsac agreements",
      enables:
        "Agreement drafts (each pipeline's kinds, such as an NDA) prepared in Corsac the moment a deal reaches the stage, and sent from the deal page. CORSAC_API_KEY is the organisation service identity's key (an agent's, minted in Corsac on Settings → People), which reads every template shared with the organisation; a person's key sees only their own templates and stops when they are switched off.",
      variables: ["CORSAC_API_KEY", "CORSAC_ORIGIN"],
      configured: features.corsacPaper(),
    },
    {
      id: "pulse_handoff",
      label: "Pulse handoff",
      enables: "A closed-won deal provisioning its delivery workstream in Pulse.",
      variables: ["PULSE_HANDOFF_URL", "PULSE_HANDOFF_SECRET"],
      configured: features.pulseHandoff(),
    },
    {
      id: "bug_reports",
      label: "Bug-report button",
      enables: "The sidebar bug report, filed as a Pulse work item.",
      variables: ["PULSE_ORIGIN", "PULSE_BUG_INTAKE_SECRET"],
      configured: features.bugReports(),
    },
    {
      id: "acquisition_worker",
      label: "Acquisition worker",
      enables: "The LinkedIn public-job prospecting engine; off while DISABLED_MODULES names acquisition.",
      variables: ["ACQUISITION_WORKER_SECRET"],
      // With the module off its routes 404, so the worker has nothing to poll
      // whatever secret it holds.
      configured: features.acquisitionWorker() && features.module("acquisition"),
    },
  ];
  const capabilities = [...new Set(rows.map((row) => CAPABILITY[row.id] ?? "Other"))];
  return rows
    .map((row) => ({
      ...row,
      tools: INTEGRATION_TOOLS[row.id] ?? [],
      capability: CAPABILITY[row.id] ?? "Other",
      suite: row.id in SUITE_ALTERNATIVE,
      alternative: SUITE_ALTERNATIVE[row.id] ?? null,
    }))
    .sort((a, b) => capabilities.indexOf(a.capability) - capabilities.indexOf(b.capability) || Number(b.suite) - Number(a.suite));
}

/** The ids that are configured — what `buildServer` needs to decide tool registration. */
export function enabledIntegrations(): string[] {
  return listIntegrations()
    .filter((i) => i.configured)
    .map((i) => i.id);
}

/**
 * The whole shape of the instance in one answer: which optional modules are on,
 * which integrations are configured, and what is missing to change either.
 *
 * One tool rather than two because the question an operator or an agent asks is
 * "what is this instance", and getting it as modules-here / integrations-there
 * means knowing to ask twice.
 */
export function describeInstance() {
  const off = disabledModuleNames();
  return {
    modules: OPTIONAL_MODULES.map((id) => ({
      id,
      on: !off.includes(id),
      /** Modules are named in `DISABLED_MODULES`, so turning one OFF adds it. */
      variable: "DISABLED_MODULES",
    })),
    integrations: listIntegrations(),
    /** Who invites people, sets their role and removes access: Codefox Admin (at `adminUrl`), or Settings → People. */
    people: {
      managedBy: peopleManagedBy(),
      adminUrl: features.peopleFromAdmin() ? (centralDirectoryConfig()?.adminUrl ?? null) : null,
      variable: "PEOPLE_MANAGED_BY",
    },
    note:
      "Modules and integrations are set in the box's environment file and take effect on restart; " +
      "`set_setting` cannot write them. An integration is on when all of its variables are set, unless " +
      "its `enables` sentence names what keeps it off. Integrations are listed by `capability`, a Foxden " +
      "product (`suite: true`) first; its `alternative` says how to get the same with a tool of your own, or is null " +
      "when only the suite product does it. Use `list_settings` for the values that change without a restart, " +
      "`list_fields` for the fields each record type holds, `list_pipelines` for the deal stages and " +
      "`list_dashboards` for the dashboards people built and what one can hold.",
  };
}
