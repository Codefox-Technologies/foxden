const ABOUT: Record<string, string> = {
  "": "Home: every record that names you, by date or by stage, the decisions waiting on you, the SLAs at risk and today in your other apps. Tick a record off when it is done. The bell holds your notices.",
  projects: "Projects: every board you can open as a job on one time line, late first, or everyone's open work by person. A new project is a title and its tasks: paste a list to add many.",
  "projects/new": "New project: a title, then one task on each line with who does it and by when. The sentence under the tasks says who can see it. Start project makes it at once and you own it; Propose project asks a manager first.",
  time: "My time: the hours you logged and booked, a week at a time. Start a timer from the Time field on a record.",
  b: "A board: its records, drawn as each of its views. Filter, sort and group a view from the toolbar, and open a record to see all of it.",
  records: "A record: its fields, updates, files, time and history.",
  dashboards: "Dashboards: figures and charts across boards. Everyone sees them over the records they can read.",
  automations: "Automations: when something happens, do something. Each run is listed with what it did.",
  "automations/new": "New automation: choose what starts it, then what it does. Turn it on once you have checked who it reaches.",
  "automations/runs": "A run: each step the automation took on this occasion, and what came of it.",
  templates: "Templates: a board or a whole solution to start from, previewed with sample records.",
  search: "Search: the titles and text of every record you can see.",
  boards: "New board: choose what it holds and who can see it, or start from a template.",
  settings: "Settings: your own choices first, then how this workspace is set up.",
  "settings/security": "Security: where you're signed in, your API keys, whether others see you're here, what this browser shows you, and what has happened to your account.",
  "settings/workspace": "Workspace: the timezone and first day of the week, working hours and holidays, the currency, how long a new public link works, AI, archived boards to restore, and any board without an owner.",
  "settings/people": "People: who can use this workspace and at which level.",
  "settings/teams": "Teams: the groups work is routed to. Automations assign and notify a team, and an approval step can name one.",
  "settings/clients": "Client accounts: your customers and their contacts, who sign in to the client portal. A record belongs to one account at most.",
  "settings/portal": "Client portal: turn it on or off, choose how contacts sign in, and set its name, logo, words and domains. What each board shows is set on that board, under Board options, Client portal.",
  "settings/approval-policies": "Approval policies: who approves a record, in which steps, and what happens when nobody does. An automation asks for one with its Ask for approval step.",
  "settings/sla": "SLA policies: how soon a record needs a first response and an end. The matching policy with the lowest rank starts the clock, and Home lists the ones close to their deadline.",
  "settings/documents": "Documents and emails: what a record prints as a PDF, and what an automation sends by email.",
  "settings/sharing": "Sharing: every link anyone can open without signing in, to a view or a form, with a way to stop each one.",
  "settings/changes": "Changes: what waits for a yes before it changes this workspace, and what was applied. Propose undo asks to take one back.",
  "settings/webhooks": "Mail and webhooks: the mailboxes and addresses other systems send to, and the keys that sign what automations send out.",
  "settings/audit": "Activity log: who did what, and when, newest first. What happened on a private board you're not on shows that it happened, never what it was.",
  "settings/sign-in": "Sign-in: the providers people can sign in with. Google and email links are set up on the server.",
  "settings/updates": "Updates: the version this server runs, and whether there is a newer one.",
};

export function helpFor(pathname: string): string {
  const parts = pathname.split("/").filter(Boolean);
  for (let n = parts.length; n > 0; n--) {
    const about = ABOUT[parts.slice(0, n).join("/")];
    if (about) return about;
  }
  return parts.length ? "Boards, the work on them, and what happens next." : ABOUT[""]!;
}
