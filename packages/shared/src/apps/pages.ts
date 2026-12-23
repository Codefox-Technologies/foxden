/**
 * Every product's pages, as every product's ⌘K offers them: one palette that reaches every page of every app, the
 * deep ones included (each settings tab, each import, each "new" page), not only the main ones, and not only in the
 * app it is drawn in (`packages/brand/react/CommandPalette.tsx`, `SuiteKeys`). A row is `<that app's origin><path>`,
 * so this holds paths only, never an origin.
 *
 * Every page a signed-in person opens from that product's own menus, with no dynamic segment of its own choosing
 * (a record's id is the search's job). A palette in another app cannot know a person's level there, so a page for
 * the people who manage a product is listed too: that product decides, and sends anyone else to their own start, as
 * its menu would. Left out: sign-in, password and first-boot pages, public pages (a recipient's, a form's, the trust
 * pages), a partner's or a client's portal, and an old address kept only to redirect. Labels are the product's
 * own words for the page; `section` names the part of the product it sits in when the label alone would not say.
 * Dependency-free, like `registry.ts`, beside which it sits.
 *
 * No test checks this list: a page added, renamed or removed in a product is added, renamed or removed here by hand.
 */

import type { AppId } from "../contracts/events.ts";

export interface SuitePage {
  /** The page's path in its product, from `/`. */
  path: string;
  /** The product's own label for it. */
  label: string;
  /** The part of the product it sits in ("Settings"), drawn beside the label and searched with it. */
  section?: string;
  /** Other words a person might type for it. */
  search?: readonly string[];
}

const SETTINGS = "Settings";

export const SUITE_PAGES: Readonly<Partial<Record<AppId, readonly SuitePage[]>>> = {
  recall: [
    { path: "/", label: "Meetings", search: ["notes", "calls", "transcripts", "recordings", "calendar"] },
    { path: "/encrypted", label: "Encrypted meetings", search: ["private", "sealed", "end to end", "passkey"] },
    { path: "/settings/calendar", label: "Calendar", section: SETTINGS, search: ["connect", "join", "auto record", "google", "outlook"] },
    { path: "/settings/people", label: "People", section: SETTINGS, search: ["members", "team", "invite", "levels"] },
    { path: "/settings/organization", label: "Company", section: SETTINGS, search: ["organisation", "name", "sharing", "branding", "logo", "defaults"] },
    { path: "/settings/glossary", label: "Glossary", section: SETTINGS, search: ["vocabulary", "words", "names", "spelling", "transcription"] },
    { path: "/settings/notetaker", label: "Notetaker", section: SETTINGS, search: ["bot", "account", "google meet", "zoom", "teams", "connect", "fleet"] },
    { path: "/settings/updates", label: "Updates", section: SETTINGS, search: ["version", "upgrade", "release"] },
    { path: "/settings/activity", label: "Activity log", section: SETTINGS, search: ["audit", "history", "who changed"] },
  ],
  fennec: [
    { path: "/", label: "Overview", search: ["home", "my week", "today", "dashboard"] },
    { path: "/tasks", label: "Tasks", search: ["todo", "reminder", "follow up", "overdue"] },
    { path: "/leads", label: "Leads", search: ["inbound", "prospects", "to work"] },
    { path: "/leads/prospect", label: "Prospect from Lusha", search: ["lusha", "find leads", "enrich", "prospecting"] },
    { path: "/leads/meetings", label: "From meetings", section: "Leads", search: ["arctic", "unmatched meetings", "attendees"] },
    { path: "/deals", label: "Opportunities", search: ["deals", "win back", "lost deals", "pipeline", "board", "stages"] },
    { path: "/companies", label: "Companies", search: ["accounts", "organisations", "customers"] },
    { path: "/contacts", label: "Contacts", search: ["people", "customers"] },
    { path: "/partners", label: "Partners", search: ["referrers", "payouts"] },
    { path: "/partner-leads", label: "Partnership leads", search: ["partners", "referrals", "introductions"] },
    { path: "/reports", label: "Reports", search: ["analytics", "dashboards", "sales performance"] },
    { path: "/import", label: "Import", search: ["csv", "upload", "spreadsheet", "leads", "opportunities", "companies", "contacts", "partners", "tasks", "notes", "price lists"] },
    { path: "/settings/account", label: "Your account", section: SETTINGS, search: ["profile", "password", "phone", "signature"] },
    { path: "/settings", label: "Workspace", section: SETTINGS, search: ["instance", "company", "name", "domain", "currencies", "dates", "options", "configuration", "dialling region", "modules", "features", "turn on", "switch off"] },
    { path: "/settings/pipelines", label: "Pipelines", section: SETTINGS, search: ["stages", "deal stages", "board"] },
    { path: "/settings/targets", label: "Sales targets", section: SETTINGS, search: ["quota", "goals", "calling target"] },
    { path: "/settings/templates", label: "Templates", section: SETTINGS, search: ["email templates", "snippets"] },
    { path: "/settings/catalogue", label: "Catalogue", section: SETTINGS, search: ["products", "price lists", "pricing"] },
    { path: "/settings/rules", label: "Automation", section: SETTINGS, search: ["rules", "workflows", "triggers"] },
    { path: "/settings/customize", label: "Fields and lists", section: SETTINGS, search: ["fields", "custom fields", "picklists", "dropdowns", "lead sources", "company sizes", "layout"] },
    { path: "/settings/people", label: "People", section: SETTINGS, search: ["team", "users", "members", "invite", "access"] },
    { path: "/settings/audit", label: "Activity log", section: SETTINGS, search: ["audit", "history", "who changed"] },
    { path: "/settings/integrations", label: "Integrations", section: SETTINGS, search: ["connect", "google", "microsoft", "lusha", "slack", "webhooks", "documents", "agreement templates"] },
    { path: "/settings/jobs", label: "Background work", section: SETTINGS, search: ["job queue", "background jobs", "outbox", "failed"] },
    { path: "/settings/updates", label: "Updates", section: SETTINGS, search: ["version", "upgrade", "release"] },
  ],
  corsac: [
    { path: "/documents", label: "Documents", search: ["sign", "signatures", "envelopes", "contracts"] },
    { path: "/documents?new=1", label: "New document", search: ["upload", "send for signature", "create", "contract"] },
    { path: "/documents?kind=template", label: "Templates", search: ["reusable", "direct link", "bulk send"] },
    { path: "/documents?status=archived", label: "Archived documents", search: ["archive", "old", "restore"] },
    { path: "/settings", label: "Signing", section: SETTINGS, search: ["reminders", "defaults", "sharing", "branding", "logo", "certificate"] },
    { path: "/settings/people", label: "People", section: SETTINGS, search: ["team", "users", "members", "invite", "access"] },
    { path: "/settings/api-keys", label: "API and webhooks", section: SETTINGS, search: ["keys", "token", "developers", "deliveries", "events", "embed"] },
    { path: "/settings/updates", label: "Updates", section: SETTINGS, search: ["version", "upgrade", "release"] },
  ],
  pampas: [
    { path: "/forms", label: "Forms", search: ["surveys", "questionnaires", "responses", "new form"] },
    { path: "/settings", label: "Settings", search: ["preferences", "fennec", "api keys", "activity log"] },
  ],
  communications: [
    { path: "/inbox", label: "Inbox", search: ["conversations", "support", "tickets", "messages", "chat"] },
    { path: "/overview", label: "Overview", search: ["dashboard", "stats", "workload", "teammates"] },
    { path: "/knowledge", label: "Knowledge", search: ["articles", "help center", "sources", "ai answers"] },
    { path: "/channels", label: "Channels", search: ["widget", "website chat", "embed", "snippet", "slack", "whatsapp", "agent settings"] },
    { path: "/settings/staff", label: "People", section: SETTINGS, search: ["staff", "team", "agents", "invite", "inboxes", "export"] },
    { path: "/settings/updates", label: "Updates", section: SETTINGS, search: ["version", "upgrade", "release"] },
  ],
  cape: [
    { path: "/console", label: "Phone", search: ["console", "softphone", "dialer", "dial pad", "make a call", "calls", "queue", "live"] },
    { path: "/calls", label: "Calls", search: ["history", "recordings", "transcripts"] },
    { path: "/contacts", label: "Contacts", search: ["people", "address book", "phone book", "customers", "numbers"] },
    { path: "/worklist", label: "Follow-ups", search: ["worklist", "callbacks", "missed calls", "voicemail", "to do"] },
    { path: "/outreach", label: "Call lists", search: ["leads", "outbound", "auto-dial", "power dialling", "campaigns", "upload", "import", "spreadsheet"] },
    { path: "/lead", label: "Team", search: ["lead", "agents", "live", "supervise"] },
    { path: "/reports", label: "Statistics", search: ["reports", "analytics", "stats", "export"] },
    { path: "/admin", label: "Numbers", section: SETTINGS, search: ["preferences", "setup", "phone numbers", "lines", "caller id", "transfers", "forward"] },
    { path: "/admin/hours", label: "Opening hours", section: SETTINGS, search: ["schedule", "closed", "queue", "wait"] },
    { path: "/admin/calling", label: "Calling rules", section: SETTINGS, search: ["dialling", "do not call", "dnc", "opt out", "consent", "call outcomes", "dispositions"] },
    { path: "/admin/recording", label: "Recording and AI", section: SETTINGS, search: ["record calls", "consent", "retention", "transcription", "summaries", "fennec", "crm"] },
    { path: "/admin/provider", label: "Phone provider", section: SETTINGS, search: ["telephony", "carrier", "twilio", "telnyx", "sip"] },
    { path: "/admin/users", label: "People", section: SETTINGS, search: ["agents", "team", "users", "invite"] },
    { path: "/admin/access-log", label: "Activity log", section: SETTINGS, search: ["audit", "history", "access"] },
    { path: "/admin/updates", label: "Updates", section: SETTINGS, search: ["version", "upgrade", "release"] },
  ],
  library: [
    { path: "/", label: "Home", search: ["spaces", "pages", "docs", "waiting for you", "what changed", "suggestions"] },
    { path: "/spaces", label: "All spaces", search: ["spaces", "teams", "clients", "new space"] },
    { path: "/search", label: "Search", search: ["find", "documents", "pages", "files"] },
    { path: "/shared", label: "Shared with me", search: ["shared", "others", "received"] },
    { path: "/trash", label: "Trash", search: ["deleted", "restore", "bin"] },
    { path: "/rooms", label: "Rooms", search: ["data rooms", "deal rooms", "clients", "share externally"] },
    { path: "/rooms/new", label: "New room", search: ["create room", "data room", "share"] },
    { path: "/settings/account", label: "Account", section: SETTINGS, search: ["profile", "password", "name"] },
    { path: "/settings/people", label: "People", section: SETTINGS, search: ["members", "team", "invite", "levels"] },
    { path: "/settings/organisation", label: "Company", section: SETTINGS, search: ["name", "organisation", "logo", "colour", "brand", "pdf"] },
    { path: "/settings/ai", label: "AI", section: SETTINGS, search: ["ask", "answers", "search by meaning", "brain", "agents", "call notes", "briefings"] },
    { path: "/settings/space-types", label: "Space types", section: SETTINGS, search: ["spaces", "clients", "kinds"] },
    { path: "/settings/connections", label: "Connections", section: SETTINGS, search: ["fennec", "corsac", "integrations", "links in pages"] },
    { path: "/settings/updates", label: "Updates", section: SETTINGS, search: ["version", "upgrade", "release"] },
  ],
  sechura: [
    { path: "/", label: "Home", search: ["my work", "approvals", "sla", "today"] },
    { path: "/projects", label: "Projects", search: ["jobs", "timeline", "late", "who has what", "by person"] },
    { path: "/projects/new", label: "New project", search: ["start a project", "add tasks"] },
    { path: "/time", label: "My time", search: ["hours", "timesheet"] },
    { path: "/dashboards", label: "Dashboards" },
    { path: "/automations", label: "Automations", search: ["recurrence", "repeat"] },
    { path: "/automations/new", label: "New automation" },
    { path: "/boards/new", label: "New board" },
    { path: "/templates", label: "Start from a template" },
    { path: "/search", label: "Search" },
    { path: "/settings/security", label: "Security", section: SETTINGS, search: ["sessions", "api keys", "password"] },
    { path: "/settings/workspace", label: "Workspace", section: SETTINGS, search: ["calendar", "holidays", "currency", "ai"] },
    { path: "/settings/people", label: "People", section: SETTINGS, search: ["directory", "scim"] },
    { path: "/settings/teams", label: "Teams", section: SETTINGS, search: ["roles"] },
    { path: "/settings/clients", label: "Client accounts", section: SETTINGS },
    { path: "/settings/portal", label: "Client portal", section: SETTINGS },
    { path: "/settings/approval-policies", label: "Approval policies", section: SETTINGS },
    { path: "/settings/sla", label: "SLA policies", section: SETTINGS },
    { path: "/settings/documents", label: "Documents and emails", section: SETTINGS, search: ["templates", "pdf"] },
    { path: "/settings/sharing", label: "Sharing", section: SETTINGS, search: ["public links"] },
    { path: "/settings/changes", label: "Changes", section: SETTINGS, search: ["change sets", "history", "undo"] },
    { path: "/settings/webhooks", label: "Mail and webhooks", section: SETTINGS, search: ["mailbox", "inbound email"] },
    { path: "/settings/audit", label: "Activity log", section: SETTINGS, search: ["audit"] },
    { path: "/settings/sign-in", label: "Sign-in", section: SETTINGS },
    { path: "/settings/updates", label: "Updates", section: SETTINGS },
  ],
  growth: [
    { path: "/", label: "Home", search: ["start", "overview"] },
    { path: "/contacts", label: "Contacts", search: ["audience", "subscribers", "mailing list", "people", "import", "csv", "mailchimp", "upload list"] },
    { path: "/segments", label: "Segments", search: ["groups", "lists", "audience", "filters"] },
    { path: "/segments/new", label: "New segment", section: "Segments", search: ["make a segment", "group of contacts", "rules"] },
    { path: "/topics", label: "Topics", search: ["newsletter", "subscriptions", "lists"] },
    { path: "/do-not-mail", label: "Do not mail", search: ["suppressions", "unsubscribed", "bounced", "blocked"] },
    { path: "/campaigns", label: "Emails", search: ["email campaigns", "send a newsletter", "mailing", "email blast", "scheduled emails"] },
    { path: "/campaigns?new=1", label: "New email", section: "Emails", search: ["new campaign", "send an email", "write a newsletter", "schedule an email"] },
    { path: "/templates", label: "Templates", search: ["email templates", "newsletter", "email editor", "design an email", "starters"] },
    { path: "/results", label: "Results", search: ["email results", "clicks", "opens", "open rate", "click rate", "which email worked", "unsubscribes", "won deals", "revenue", "attribution", "marketing costs", "cost per customer", "spend by channel"] },
    { path: "/forms", label: "Forms", search: ["subscribe forms", "sign-up form", "signup", "embed", "newsletter form"] },
    { path: "/settings/people", label: "People", section: SETTINGS, search: ["members", "team", "invite", "levels"] },
    { path: "/settings/sending", label: "Sending", section: SETTINGS, search: ["senders", "from address", "domain", "spf", "dkim", "dmarc", "daily limit", "test email", "company name", "postal address", "tracking", "opens and clicks", "mail service", "smtp", "amazon ses", "postmark", "bounces", "bounce mailbox", "deliverability"] },
    { path: "/settings/privacy", label: "Privacy", section: SETTINGS, search: ["agents", "hold", "waits for a person", "ai assistant", "erase a person", "data request", "subject access", "export a person's data", "gdpr", "popia", "how long it is kept", "said yes to ads", "ads question"] },
    { path: "/settings/connections", label: "Connections", section: SETTINGS, search: ["setup", "providers", "slack", "microsoft teams", "webhook", "posting service", "zernio", "linkedin app", "meta app", "ad platforms", "google ads api", "fennec", "crm", "companies house"] },
    { path: "/settings/updates", label: "Updates", section: SETTINGS, search: ["version", "upgrade", "release"] },
    { path: "/settings/activity", label: "Activity log", section: SETTINGS, search: ["audit", "history", "who changed", "who changed consent settings", "requests handled"] },
    // Growth's release 2 areas, each between its own two lines.
    // journeys: start
    { path: "/journeys", label: "Journeys", search: ["automations", "automated emails", "drip", "welcome series", "email sequence", "nurture", "win back", "anniversary"] },
    { path: "/journeys?new=1", label: "New journey", section: "Journeys", search: ["set up an automation", "welcome email series", "follow-up emails", "drip campaign"] },
    // journeys: end

    // pages: start
    { path: "/pages", label: "Pages", search: ["landing pages", "web pages", "publish a page", "sign-up page", "event page"] },
    { path: "/links", label: "Short links", search: ["short link", "qr code", "flyer link", "go link", "link clicks"] },
    { path: "/pages?menu=1", label: "Site menu", section: "Pages", search: ["menu", "navigation", "site menu", "nav bar", "pages menu"] },
    // pages: end

    // studio: start
    { path: "/studio", label: "Studio", search: ["write an email", "draft", "brand voice", "calls", "meetings", "material", "content", "routine", "newsletter draft"] },
    { path: "/studio?routine=new", label: "New routine", section: "Studio", search: ["make a routine", "schedule a draft", "recap after a webinar"] },
    { path: "/settings/studio", label: "Writing", section: SETTINGS, search: ["brand voice", "tone", "words we avoid", "sign-off", "what the studio may read", "languages", "translations", "footer words", "drafts from feeds", "blog to social"] },
    // studio: end

    // social: start
    { path: "/calendar", label: "Calendar", search: ["marketing calendar", "content calendar", "what goes out", "schedule", "planner", "this week"] },
    { path: "/posts", label: "Posts", search: ["social posts", "bluesky", "mastodon", "linkedin", "facebook", "instagram", "social media"] },
    { path: "/posts/new", label: "New post", section: "Posts", search: ["write a post", "post to bluesky", "post to linkedin", "schedule a post"] },
    { path: "/social/accounts", label: "Social accounts", search: ["connect bluesky", "connect mastodon", "linkedin", "facebook", "instagram", "reconnect"] },
    // social: end

    // plans: start
    { path: "/plans", label: "Campaigns", search: ["plans", "new campaign", "launch", "launch plan", "campaign plan", "product launch", "goal", "new launch plan", "what a launch brought"] },
    // plans: end

    // feedback: start
    { path: "/reviews", label: "Reviews", search: ["review requests", "google reviews", "trustpilot", "g2", "testimonials", "customer quotes"] },
    // feedback: end

    // listening: start
    { path: "/inbox", label: "Inbox", search: ["comments", "mentions", "replies", "answer customers", "social inbox"] },
    { path: "/listening", label: "Listening", search: ["social listening", "watch list", "watch words", "competitors", "sources", "bluesky", "mastodon", "news", "reddit"] },
    { path: "/listening?watch=new", label: "New watch item", section: "Listening", search: ["listen for my company", "track a competitor", "monitor a hashtag"] },
    { path: "/inbox?status=heard", label: "Everything heard", section: "Inbox", search: ["every mention", "export mentions", "mentions csv", "what was heard"] },
    { path: "/settings/listening", label: "Listening", section: SETTINGS, search: ["how long mentions are kept", "who may answer", "answer times", "mood ai limit", "forgotten authors"] },
    // listening: end

    // revenue: start
    { path: "/results/website", label: "Website", section: "Results", search: ["website visits", "page views", "traffic", "where visits came from", "goals", "actions"] },
    { path: "/settings/tracking", label: "Websites", section: SETTINGS, search: ["website tracking", "tracking script", "cookie consent", "who is asked first", "privacy notice words", "custom domain", "own domain", "page address", "dns record", "attribution model", "lookback", "who sees revenue"] },
    // revenue: end

    // blog: start
    { path: "/blog", label: "Blog", search: ["blog posts", "articles", "write a post", "rss feed", "categories"] },
    { path: "/blog/settings", label: "Blog settings", section: "Blog", search: ["blog address", "blog domain", "rss feed", "blog footer", "privacy link", "sitemap", "blog categories", "blog menu", "category page"] },
    { path: "/guides", label: "Guides", search: ["lead magnet", "downloads", "ebook", "guide download", "pdf", "make a guide"] },
    { path: "/sites", label: "On your site", search: ["pop-up", "website forms", "site script", "embed on my website"] },
    // blog: end

    // paid: start
    { path: "/ads", label: "Ads", search: ["audiences", "conversions", "custom audiences", "customer match", "google ads", "meta ads", "linkedin ads"] },
    { path: "/ads?new=audience", label: "New ad audience", section: "Ads", search: ["make an ad audience", "sync a segment to ads"] },
    { path: "/ads?new=conversion", label: "New ad conversion", section: "Ads", search: ["tell google ads about won deals", "send conversions to meta"] },
    { path: "/ads#accounts", label: "Ad accounts", search: ["connect google ads", "connect meta ads", "linkedin ad account", "microsoft advertising account"] },
    // paid: end

    // Round A: its two new areas, then its foundation's destinations. Round A's work in existing areas
    // (the social composer, journeys and stages, the small wins) adds its rows in those areas' own places above.
    // emails: start
    { path: "/campaigns?archive=1", label: "Public archives", section: "Emails", search: ["email archive", "past newsletters", "newsletter archive", "public archive"] },
    // emails: end

    // Round B: its four new areas, each a row in the step that builds its page (a coming page has its row
    // now). Outgoing events add theirs in the destinations' place above; surveys and site capture in feedback's and
    // pages'.
    // scoring: start
    { path: "/scores", label: "Scores", section: "People", search: ["lead score", "lead scoring", "hot leads", "warming up", "engagement score", "point rules", "thresholds"] },
    // scoring: end

    // outbound: start
    { path: "/outreach", label: "Outreach", search: ["sequences", "cold email", "outbound", "prospects", "follow-ups", "linkedin tasks", "calls to make"] },
    { path: "/outreach?new=1", label: "New sequence", section: "Outreach", search: ["new outreach sequence", "cold email sequence", "start a sequence"] },
    { path: "/settings/outreach", label: "Outreach settings", section: SETTINGS, search: ["cold email domain", "mailbox daily limit", "sending window", "warm up", "bounce pause", "stop words", "country rules", "can-spam", "casl", "gmail outreach", "outlook outreach", "cold email inbox"] },
    // outbound: end

    // Round C's watching (C5), built on round A's integration.
    // watching: start
    // watching: end
    // Round C: the report builder.
    // reports: start
    { path: "/results/reports", label: "Reports", section: "Results", search: ["custom report", "report builder", "group by campaign", "count by source", "saved report", "share dashboard link", "public results link", "weekly analytics email"] },
    // reports: end
  ],
  pulse: [
    { path: "/console", label: "Overview", search: ["home", "attention", "company"] },
    { path: "/console/plan", label: "Timeline", search: ["schedule", "projects", "phases"] },
    { path: "/console/triage", label: "Triage", search: ["raised", "portal"] },
    { path: "/console/tickets", label: "All tickets", search: ["board", "work", "workstreams", "my work"] },
    { path: "/console/discovery", label: "Discovery", search: ["folders", "documents", "files"] },
    { path: "/console/codebase", label: "Codebase", search: ["repositories", "code", "github"] },
    { path: "/console/probe", label: "Probe", search: ["qa", "skills", "runs"] },
    { path: "/console/people", label: "People board", search: ["team", "capacity", "assignments"] },
    { path: "/console/access", label: "Access control", section: SETTINGS, search: ["people", "permissions", "clients", "invite"] },
    { path: "/console/updates", label: "Updates", section: SETTINGS, search: ["version", "upgrade", "release"] },
  ],
  management: [
    { path: "/today", label: "Today", search: ["my day", "to do", "due", "overdue", "agenda", "what is on"] },
    { path: "/", label: "Home", search: ["workspace", "overview", "dashboard"] },
    { path: "/people", label: "People", search: ["members", "users", "agents", "access", "invite", "invitations", "pending", "microsoft 365", "google workspace", "directory sync"] },
    { path: "/settings/company", label: "Company", search: ["name", "brand", "logo"] },
    { path: "/settings/company/do-not-contact", label: "Do not contact", search: ["do not call", "unsubscribed", "opted out", "suppression", "refusals"] },
    { path: "/settings/company/shared-outside", label: "Shared outside", search: ["public links", "external sharing", "guests", "revoke", "data room", "signature requests"] },
    { path: "/settings/sign-in", label: "Sign-in", search: ["domain", "google", "microsoft", "email"] },
    { path: "/usage", label: "AI", search: ["usage", "costs", "keys", "models", "spend", "limits", "routing"] },
    { path: "/assistants", label: "Assistants", search: ["agents", "bots", "mcp", "tool calls", "failures", "scheduled", "events", "webhooks", "run without asking"] },
    { path: "/connections", label: "Connect your assistant", search: ["assistant", "claude", "mcp", "chatgpt", "cursor"] },
    { path: "/profile", label: "Your profile", search: ["name", "photo", "picture", "account", "me", "my products", "my level"] },
    { path: "/audit", label: "Activity", search: ["audit", "log", "history", "who changed"] },
    { path: "/products", label: "Products", search: ["products", "installed", "updates", "version", "restart", "setup"] },
    { path: "/server/connections", label: "Connections", search: ["email", "google", "microsoft", "sender"] },
    { path: "/server/backups", label: "Backups", search: ["backup", "restore", "off-site"] },
    { path: "/server/system", label: "System", search: ["domain", "address", "health", "server"] },
  ],
};
