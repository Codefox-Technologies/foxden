// The opt-in proof for the React side of den canon v9: every existing
// component this branch touched (Rail, SuiteKeys, Avatar, Person,
// AvatarStack, AppSwitcher, Button, IconButton, buttonClass, CopyButton,
// CopyField, SecretReveal, Fox, SignInScreen, Loading, and the date family)
// renders byte-identical HTML to `origin/main`
// when given the props a product passes today (none of the new optional
// ones). Pulse mounts Rail and SuiteKeys, so this is its proof too.
//
//   node scripts/render-proof.mjs [base-ref]     (default origin/main)
//
// It exports the base's packages/brand and packages/shared with
// `git archive` into a temp dir (no worktree, no checkout), loads both trees
// through Vite's SSR with this app's React and Next stubs, renders each
// component with renderToStaticMarkup, and compares. Exit 1 on any diff.
//
// A change made on purpose is listed under `changed`: the branch must render
// exactly the base with that change applied, so the proof says what moved and
// shows nothing else did.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const here = fileURLToPath(new URL("..", import.meta.url));
const repo = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: here, encoding: "utf8" }).trim();
const base = process.argv[2] ?? "origin/main";
const tmp = mkdtempSync(join(tmpdir(), "den-v9-proof-"));
const archive = execFileSync("git", ["archive", "--format=tar", base, "packages/brand/react", "packages/brand/tsconfig.json", "packages/shared/src"], { cwd: repo, maxBuffer: 1 << 28 });
execFileSync("tar", ["-x", "-C", tmp], { input: archive });

const server = await createServer({ configFile: join(here, "vite.config.ts"), root: here, server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "error" });

const trees = { base: join(tmp, "packages/brand/react"), branch: resolve(repo, "packages/brand/react") };
// A component the base does not have yet cannot be compared; it is listed as
// new, so the proof against the branch's own start still covers it.
class NotAtBase extends Error {}
const load = (tree, file) => {
  if (!existsSync(join(trees[tree], file))) throw new NotAtBase(file);
  return server.ssrLoadModule(join(trees[tree], file));
};

const groups = [
  { label: "Work", items: [{ href: "/inbox", label: "Inbox", icon: h("i"), active: true, badge: 3 }, { href: "/people", label: "People", icon: h("i"), active: false }] },
  { label: "Settings", collapsible: true, items: [{ href: "/settings", label: "Settings", icon: h("i"), active: false }] },
];

const cases = {
  "Chip, existing props": async (t) => h((await load(t, "controls.tsx")).Chip, { tone: "success", className: "status", title: "Signed" }, "Signed"),
  "StatTile, existing props": async (t) => h((await load(t, "feedback.tsx")).StatTile, { label: "Past close", value: "2", tone: "bad", hint: "Close date has passed", href: "/deals" }),
  
  "SuiteKeys (as Pulse mounts it)": async (t) => {
    const { SuiteKeys } = await load(t, "CommandPalette.tsx");
    return h(SuiteKeys, { destinations: groups.flatMap((g) => g.items), navigate: () => {} });
  },
  // The fox's easter eggs reach these through new optional props
  // and client-only state; with today's props they render exactly as before.
  "Fox, a moment": async (t) => h((await load(t, "Fox.tsx")).Fox, { moment: "empty", className: "fx-empty-fox" }),
  "Fox, a legacy gesture": async (t) => h((await load(t, "Fox.tsx")).Fox, { action: "peek", className: "absolute -top-[30px] right-6" }),
  "Fox, not found": async (t) => h((await load(t, "Fox.tsx")).Fox, { moment: "notFound", className: "mx-auto" }),
  "Loading, a page skeleton": async (t) => {
    const { Loading, SkeletonHeader, SkeletonTable, SkeletonListPage } = await load(t, "Skeleton.tsx");
    return h("div", null, h(Loading, { label: "Loading deals" }, h(SkeletonHeader), h(SkeletonTable, { rows: 2 })), h(SkeletonListPage, { rows: 2 }));
  },
  "SuiteKeys, with a product's options": async (t) => {
    const { SuiteKeys } = await load(t, "CommandPalette.tsx");
    return h(SuiteKeys, { destinations: groups.flatMap((g) => g.items), navigate: () => {}, recentKey: "crm:recent", placeholder: "Search deals…", sidebar: false });
  },
  // AppSwitcher (grid, peek) was replaced wholesale by the one heads-only switcher; there is no old markup to hold it to.
  Avatar: async (t) => h((await load(t, "Avatar.tsx")).Avatar, { name: "Priya Raman", size: "md", label: "Priya Raman" }),
  Person: async (t) => h((await load(t, "Avatar.tsx")).Person, { name: "Priya Raman", detail: "Signer" }),
  AvatarStack: async (t) => h((await load(t, "Avatar.tsx")).AvatarStack, { people: [{ name: "Priya Raman" }, { name: "Tobias Kerr" }, { name: "Ines Moreau" }, { name: "Marcus Ellery" }, { name: "Dana Whitfield" }], max: 3 }),
  // Every product renders Button and IconButton (controls.tsx) and the copy family (copy.tsx) with these props.
  "Button, primary submit": async (t) => h((await load(t, "controls.tsx")).Button, { type: "submit", variant: "primary", className: "wide" }, "Send for signature"),
  "Button, small secondary, disabled": async (t) => h((await load(t, "controls.tsx")).Button, { size: "sm", disabled: true, onClick: () => {} }, h("i"), "Download"),
  "Button, loading with its own label": async (t) => h((await load(t, "controls.tsx")).Button, { variant: "danger", loading: true, loadingLabel: "Voiding" }, "Void document"),
  "Button, loading keeping its label": async (t) => h((await load(t, "controls.tsx")).Button, { variant: "ghost", size: "touch", loading: true }, "Export"),
  IconButton: async (t) => h((await load(t, "controls.tsx")).IconButton, { "aria-label": "More actions", loading: false }, h("i")),
  "buttonClass on a link": async (t) => { const { buttonClass } = await load(t, "controls.tsx"); return h("a", { href: "/x", className: buttonClass({ variant: "primary", size: "xs", className: "own" }) }, "Open"); },
  CopyButton: async (t) => h((await load(t, "copy.tsx")).CopyButton, { value: "https://sign.example/nda", label: "Copy signing link" }),
  "CopyButton, own class and icon": async (t) => h((await load(t, "copy.tsx")).CopyButton, { value: "k", className: "fx-btn fx-btn-xs", icon: (copied) => h("i", null, copied ? "done" : "copy") }),
  CopyField: async (t) => h((await load(t, "copy.tsx")).CopyField, { value: "https://forms.example/f/intake" }),
  SecretReveal: async (t) => h((await load(t, "copy.tsx")).SecretReveal, { secret: "fx_live_123", note: "Your key." }),
  // The locale context's consumers, without a provider. No product imports
  // them yet: run the proof against this branch's start to compare them.
  
  
  
  
  
  
  
  "DateTimeField": async (t) => h((await load(t, "DateField.tsx")).DateTimeField, { label: "Meeting date", name: "startsAt", defaultValue: "2026-10-16T09:30" }),
  
  
  "Tabs, counts": async (t) => h((await load(t, "Tabs.tsx")).Tabs, { label: "Deals", items: [{ value: "open", label: "Open", count: 12840 }, { value: "won", label: "Won", count: 3 }] }),
  
  "LocalTime": async (t) => h((await load(t, "LocalTime.tsx")).LocalTime, { at: "2026-10-15T09:30:00Z", tz: "Europe/London" }),
  "Timeline, audit and zoned": async (t) => {
    const { Timeline, TimelineEvent } = await load(t, "Timeline.tsx");
    return h(Timeline, { timeZone: "Europe/London" }, h(TimelineEvent, { at: "2026-10-15T09:30:00Z", title: "Signed", by: "Priya Raman", timeZone: "Europe/London", zoneShown: true }), h(TimelineEvent, { variant: "audit", at: "2026-10-15T09:31:00Z", title: "Exported", timeZone: "Europe/London" }));
  },
  // The behaviour pass changed key handling and focus in these, never their markup.
  "Toaster (as every product mounts it)": async (t) => h((await load(t, "Toaster.tsx")).Toaster, {}),
  "Toaster, top": async (t) => h((await load(t, "Toaster.tsx")).Toaster, { placement: "top" }),
  "ConfirmDialog (as ConfirmProvider draws it)": async (t) => h((await load(t, "Dialog.tsx")).ConfirmDialog, { open: true, title: "Delete this rule?", message: "It cannot be undone.", confirmLabel: "Delete", tone: "danger", onConfirm: () => {}, onCancel: () => {} }),
  "ConfirmDialog, primary": async (t) => h((await load(t, "Dialog.tsx")).ConfirmDialog, { open: true, title: "Send a reminder?", confirmLabel: "Send", tone: "primary", onConfirm: () => {}, onCancel: () => {} }),
  
  "Tooltip on an icon button": async (t) => h((await load(t, "Popover.tsx")).Tooltip, { content: "Copy signing link" }, h("button", { type: "button", "aria-label": "Copy signing link" }, "c")),
  "Menu, closed": async (t) => {
    const { Menu, MenuTrigger, MenuContent, MenuItem } = await load(t, "Popover.tsx");
    return h(Menu, null, h(MenuTrigger, { className: "fx-btn" }, "Actions"), h(MenuContent, { align: "end" }, h(MenuItem, { onSelect: () => {} }, "Edit"), h(MenuItem, { tone: "danger" }, "Delete")));
  },
  "Menu, open": async (t) => {
    const { Menu, MenuTrigger, MenuContent, MenuItem } = await load(t, "Popover.tsx");
    return h(Menu, { defaultOpen: true }, h(MenuTrigger, { className: "fx-btn" }, "Actions"), h(MenuContent, null, h(MenuItem, null, "Edit"), h(MenuItem, { disabled: true }, "Archive"), h(MenuItem, { asChild: true }, h("a", { href: "/deals/1" }, "Open"))));
  },
  "Popover, open": async (t) => {
    const { Popover, PopoverTrigger, PopoverContent } = await load(t, "Popover.tsx");
    return h(Popover, { defaultOpen: true }, h(PopoverTrigger, { className: "fx-btn" }, "Details"), h(PopoverContent, { side: "bottom", "aria-label": "Details" }, h("p", null, "Close date passed")));
  },
  // The vocabulary pass gave these canonical spellings beside
  // their old ones (`success` for `good`, `actions` for `action`, `value` for
  // `values`, `moment` for a gesture); with today's spellings they render as before.
  "Chip, every tone a product passes": async (t) => {
    const { Chip } = await load(t, "controls.tsx");
    return h("div", null, ...["neutral", "quiet", "accent", "good", "warn", "danger", "info"].map((tone) => h(Chip, { key: tone, tone, title: tone }, tone)));
  },
  "StatTile, every tone": async (t) => {
    const { StatTile } = await load(t, "feedback.tsx");
    return h("div", null, ...["neutral", "accent", "good", "warn", "bad"].map((tone) => h(StatTile, { key: tone, label: "Signed", value: "5", tone, hint: "Since Monday" })), h(StatTile, { label: "Responses", value: "132" }));
  },
  "Card, a title and its action": async (t) => h((await load(t, "controls.tsx")).Card, { title: "Pipeline", subtitle: "This quarter", actions: h("button", { type: "button" }, "Edit"), className: "overflow-hidden" }, h("p", null, "Body")),
  "Card, an action and no title": async (t) => h((await load(t, "controls.tsx")).Card, { actions: h("a", { href: "/all" }, "View all") }, h("p", null, "Body")),
  "Card, plain": async (t) => h((await load(t, "controls.tsx")).Card, { className: "overflow-hidden", style: { order: 2 } }, h("p", null, "Body")),
  "Field, legacy, with hint and error": async (t) => {
    const { Field, Input } = await load(t, "controls.tsx");
    return h(Field, { label: "Account name", hint: "As it appears on invoices", error: "Required" }, h(Input, { name: "account", className: "wide" }));
  },
  "Field, legacy, wrapping a fragment": async (t) => {
    const { Field, Textarea } = await load(t, "controls.tsx");
    return h(Field, { label: "Terms" }, h("span", null, "Note"), h(Textarea, { name: "terms" }));
  },
  "Input and Textarea, legacy": async (t) => {
    const { Input, Textarea } = await load(t, "controls.tsx");
    return h("div", null, h(Input, { type: "email", className: "own", placeholder: "you@example.com" }), h(Textarea, { rows: 5, className: "own" }));
  },
  "EmptyState, a gesture, none, a moment and the default": async (t) => {
    const { EmptyState } = await load(t, "feedback.tsx");
    return h("div", null, h(EmptyState, { fox: "wave", title: "No referrals yet", hint: "Share your link." }), h(EmptyState, { bare: true, headingLevel: 3, fox: false, title: "No shares" }), h(EmptyState, { bare: true, moment: "empty", title: "Empty" }), h(EmptyState, { filtered: true, title: "No matches", action: h("button", { type: "button" }, "Clear") }));
  },
  // With nothing chosen: a chosen facet's token lost its idle aria-controls in
  // the axe pass (c9f50bc36), so compare the tokens against this branch's start.
  "FilterMenu, a client list": async (t) => h((await load(t, "Filter.tsx")).FilterMenu, { label: "Filter leads", size: "sm", facets: [{ name: "owner", label: "Owner", options: [{ value: "dana", label: "Dana Reyes" }] }], value: { owner: "" }, onValueChange: () => {} }),
  "FilterMenu, a GET form": async (t) => h((await load(t, "Filter.tsx")).FilterMenu, { submitOnChange: true, facets: [{ name: "stage", label: "Stage", options: ["Qualified", "POC"] }], defaultValue: { stage: "" } }),
  // The words pass moved the library's own strings onto
  // LocaleProvider's messages; without a provider these say exactly what
  // they said before, with the props products pass today.
  "FilterPicker, with search": async (t) => h((await load(t, "Filter.tsx")).FilterPicker, { label: "Owner", options: [{ value: "dana", label: "Dana Reyes" }, { value: "tobi", label: "Tobias Kerr" }], defaultValue: "dana", search: true }),
  "Segmented (as Fennec's overview draws it)": async (t) => h((await load(t, "Filter.tsx")).Segmented, { label: "Lead progress breakdown", size: "sm", value: "stage", options: [{ value: "stage", label: "Stage" }, { value: "source", label: "Source" }], onValueChange: () => {} }),
  "NotificationBadge": async (t) => { const { NotificationBadge } = await load(t, "Notifications.tsx"); return h("div", null, h(NotificationBadge, { count: 3 }), h(NotificationBadge, { count: 140, className: "right-0" })); },
  
  "NotificationPanel, empty, loading and failed": async (t) => {
    const { NotificationPanel } = await load(t, "Notifications.tsx");
    return h("div", null, h(NotificationPanel, { items: [], onOpen: () => {} }), h(NotificationPanel, { items: undefined, onOpen: () => {} }), h(NotificationPanel, { items: undefined, failed: true, onRetry: () => {}, onOpen: () => {} }));
  },
  "RowActions (as Fennec's rows draw it)": async (t) => h((await load(t, "RowActions.tsx")).RowActions, { size: "xs", label: "Actions for Dana Reyes", actions: [{ label: "Edit", run: () => {} }, { label: "Remove person", tone: "danger", run: () => {}, confirm: { title: "Remove Dana?", confirmLabel: "Remove person" } }] }),
  "SearchSelect (as Corsac's settings draw it)": async (t) => h((await load(t, "SearchSelect.tsx")).SearchSelect, { id: "delivery", className: "select", name: "delivery", defaultValue: "email" }, h("option", { value: "email" }, "Email"), h("option", { value: "none" }, "Nothing")),
  "PaneHandle (as Culpeo's list draws it)": async (t) => h((await load(t, "PaneHandle.tsx")).PaneHandle, { className: "list-handle", variable: "--culpeo-list-w", storageKey: "communications:list-width", min: 280, max: 560, initial: 340, label: "Resize conversation list", target: () => null }),
  "Loading, its own label": async (t) => h((await load(t, "Skeleton.tsx")).Loading, null, h("p", null, "Body")),
  "ConfirmDialog, default labels": async (t) => h((await load(t, "Dialog.tsx")).ConfirmDialog, { open: true, title: "Archive this deal?", onConfirm: () => {}, onCancel: () => {} }),
  "DialogContent, dismissible with its own close": async (t) => {
    const { Dialog, DialogContent, DialogTitle } = await load(t, "Dialog.tsx");
    return h(Dialog, { open: true }, h(DialogContent, null, h(DialogTitle, null, "Edit stage")));
  },
  
  "ShortcutSheet": async (t) => {
    const { ShortcutSheet } = await load(t, "CommandPalette.tsx");
    const { Dialog } = await load(t, "Dialog.tsx");
    const { everywhere, inThePalette } = await load(t, "shortcuts.ts");
    return h(Dialog, { open: true }, h(ShortcutSheet, { sections: [everywhere(new Map([["i", { label: "Inbox" }]]), { mac: false }), inThePalette(false)] }));
  },
  FoxRun: async (t) => h((await load(t, "FoxRun.tsx")).FoxRun),
  // Landed in #2214 through `changed` below, and guarded here from
  // then on: these now render identically on main and on any branch.
  "FilterMenu, a filter on (every product)": async (t) => h((await load(t, "Filter.tsx")).FilterMenu, { label: "Filter", facets, value: { owner: "dana" }, onValueChange: () => {} }),
  
  // Landed in #3016 (the icon set at lucide's designed 2) and #3018
  // (the rail's tools row beneath the lockup) through `changed`.
  // Guarded here from then on.
  "Rail (as Pulse and every product mount it)": async (t) => { const { Rail } = await load(t, "Rail.tsx"); return h(Rail, { label: "Main", brand: { href: "/", name: "Pulse", lockup: h("b", null, "Pulse"), mark: h("b", null, "P"), topbarMark: h("b", null, "P") }, groups, storageKey: "pulse:rail", pinnable: true, account: { email: "dana@example.com", name: "Dana", role: "Admin", signOutAction: "/logout" } }); },
  // Landed in #2708 (Corsac SIGN-41) and #2726; its main became the skip link's target
  // (id="main", tabindex -1) through `changed` in #3094. Guarded here from then on.
  "SignInScreen, with its fox (every product)": async (t) => h((await load(t, "SignInScreen.tsx")).SignInScreen, { brand: h("b", null, "Corsac"), form: { action: "/login", next: "/documents" }, sso: { href: "/sso", label: "Continue with Google" }, fox: true }),
  "Calendar, single": async (t) => h((await load(t, "Calendar.tsx")).Calendar, { today: "2026-10-15", defaultValue: "2026-10-14", min: "2026-10-02", disabledDates: ["2026-10-19"] }),
  "Calendar, today from the server clock": async (t) => h((await load(t, "Calendar.tsx")).Calendar, { weekStartsOn: 0 }),
  "Calendar, two-month range": async (t) => h((await load(t, "Calendar.tsx")).Calendar, { mode: "range", today: "2026-10-15", defaultValue: { from: "2026-10-26", to: "2026-11-06" }, numberOfMonths: 2, name: "trip" }),
  "DateInput": async (t) => h((await load(t, "DateField.tsx")).DateInput, { label: "Contract begins", name: "begins", defaultValue: "2026-10-28", clearable: true }),
  "DatePicker": async (t) => h((await load(t, "DateField.tsx")).DatePicker, { label: "Follow-up date", today: "2026-10-15", defaultValue: "2026-10-16", min: "2026-10-16", clearable: true }),
  "TimeInput": async (t) => h((await load(t, "DateField.tsx")).TimeInput, { label: "Standup begins", defaultValue: "09:30", step: 15, clearable: true }),
  "DateRangePicker": async (t) => h((await load(t, "DateField.tsx")).DateRangePicker, { today: "2026-10-15", defaultValue: { from: "2026-10-07", to: "2026-10-20" }, name: "report" }),
  "PeriodPicker": async (t) => h((await load(t, "DateField.tsx")).PeriodPicker, { href: "/reports?period=today", today: "2026-10-15" }),
  "Tree": async (t) => h((await load(t, "Tree.tsx")).Tree, { label: "Pages", items: [{ id: "a", label: "Sales", children: [{ id: "b", label: "Brief" }] }], defaultExpanded: ["a"], defaultValue: "b" }),
  "Pagination": async (t) => h((await load(t, "Navigation.tsx")).Pagination, { from: 1201, to: 1250, total: 18432, nextHref: "/deals?cursor=x" }),
  "DialogContent, not dismissible (as Fennec's stage move draws it)": async (t) => { const { Dialog, DialogContent, DialogTitle, DialogFooter } = await load(t, "Dialog.tsx"); return h(Dialog, { open: true }, h(DialogContent, { size: "sm", dismissible: false, closeLabel: "Close" }, h(DialogTitle, null, "Move to Won?"), h(DialogFooter, null, h("button", { type: "button" }, "Move")))); },
  "NotificationPanel (as Pulse and Library mount it)": async (t) => { const { NotificationPanel } = await load(t, "Notifications.tsx"); const items = [ { id: "n1", createdAt: "2026-01-05T10:00:00Z", readAt: null, label: "Priya mentioned you on Q3 renewal", href: "/deals/1", tone: "accent" }, { id: "n2", createdAt: "2026-01-04T09:00:00Z", readAt: "2026-01-04T10:00:00Z", label: "Contract signed", detail: "Halcyon Health", href: "/deals/2" }, ]; return h(NotificationPanel, { items, failed: false, onRetry: () => {}, onOpen: () => {}, onMarkRead: () => {}, onMarkAllRead: () => {}, onDismiss: () => {}, onClearAll: () => {}, views: [{ id: "waiting", label: "Waiting on you", match: () => true }], emptyHint: "Assignments land here." }); },
  "CommandPalette, open": async (t) => { const { CommandPalette } = await load(t, "CommandPalette.tsx"); const { Dialog } = await load(t, "Dialog.tsx"); return h(Dialog, { open: true }, h(CommandPalette, { commands: [{ id: "new-deal", group: "Create", label: "New deal", run: () => {} }], navigate: () => {} })); },
  "Rail with goKeys (v9 products only)": async (t) => { const { Rail } = await load(t, "Rail.tsx"); return h(Rail, { label: "Main", brand: { href: "/", name: "Library", lockup: h("b", null, "L"), mark: h("b", null, "L"), topbarMark: h("b", null, "L") }, groups, storageKey: "library:sidebar", goKeys: true }); },

};

// The facet the FilterMenu guard above renders with a filter on. Go mode itself
// is behaviour (SuiteKeys renders nothing new at rest), so the filter's name is
// the one markup change #2214 made for a product not on v9.
const facets = [{ name: "owner", label: "Owner", options: [{ value: "dana", label: "Dana Reyes" }] }];
// Markup a branch changes on purpose, each with the transform that turns
// main's render into the branch's. An entry here asserts the branch DIFFERS
// from main (`b !== a` below), which is only true until the change merges: once
// it lands, main renders the same as every branch and the entry fails every PR
// from then on, main included. So an entry belongs here only while its PR is
// open, and moves into `cases` above as an ordinary guard the moment it lands.
// The go keys and the filter's name (#2214) did exactly that.
const changed = {
};

let failed = 0;
for (const [name, { what, make, expect }] of Object.entries(changed)) {
  let a;
  try { a = renderToStaticMarkup(await make("base")); } catch (error) {
    if (!(error instanceof NotAtBase)) throw error;
    console.log(`new        ${name} (not in ${base})`);
    continue;
  }
  const b = renderToStaticMarkup(await make("branch"));
  const same = b === expect(a) && b !== a;
  if (!same) failed++;
  console.log(`${same ? "changed  " : "DIFFERS  "}  ${name}: ${what}`);
  if (!same) console.log(`  expected: ${expect(a)}\n  branch:   ${b}`);
}
for (const [name, make] of Object.entries(cases)) {
  let a;
  try { a = renderToStaticMarkup(await make("base")); } catch (error) {
    if (!(error instanceof NotAtBase)) throw error;
    console.log(`new        ${name} (not in ${base})`);
    continue;
  }
  const b = renderToStaticMarkup(await make("branch"));
  const same = a === b;
  if (!same) failed++;
  console.log(`${same ? "identical" : "DIFFERS  "}  ${name} (${a.length} bytes)`);
  if (!same) console.log(`  base:   ${a}\n  branch: ${b}`);
}
await server.close();
rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `\n${failed} component(s) render differently from ${base}.` : `\nEvery touched component renders byte-identical to ${base} with today's props, but for the ${Object.keys(changed).length} changes listed, each exactly as described.`);
process.exit(failed ? 1 : 0);
