"use client";

import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  Building2,
  CheckSquare,
  Copy,
  ExternalLink,
  Globe,
  HeartHandshake,
  Inbox,
  Kanban,
  LayoutTemplate,
  Mail,
  Phone,
  Plus,
  SlidersHorizontal,
  Star,
  Upload,
  UserPlus,
  UserRound,
} from "lucide-react";
import { apiFetch } from "@codefox/shared/http/client";
import {
  SuiteKeys,
  type Destination,
  type PaletteCommand,
  type PaletteSource,
} from "@brand/react/CommandPalette";
import { copyText } from "@brand/react/copy";
import { toast } from "@brand/react/toast-store";
import { formatCentimes } from "@/common/money";
import { formatDateTime } from "@/components/ui";
import type {
  SearchCompany,
  SearchDeal,
  SearchPerson,
  SearchResults,
  SearchTask,
} from "@/modules/search/repository";
import { pageOfPath } from "@/modules/settings/pages";
import { FAVOURITE_ICONS, recordCommandId, useRecentRecords } from "@/components/favourites";
import { Icon as BrandIcon } from "@brand/react/icons";
import { useRecordWords } from "@/components/record-words";
import { favouriteKind, type Favourite } from "@/modules/favourites/kinds";

const icon = "size-4";

const PEOPLE = "People";
const DEALS = "Opportunities";
const PARTNERS = "Partners";
const COMPANIES = "Companies";

/** A server hit already matched on the server (typos included), so the palette's own filter must pass it. */
const found = (term: string) => [term];

function copy(label: string, value: string): PaletteCommand {
  return {
    id: `copy:${label}`,
    group: "Actions",
    label: `Copy ${label}`,
    hint: value,
    icon: <Copy className={icon} />,
    run: () => void copyText(value).then((ok) => toast(ok ? `Copied ${label}` : `Couldn't copy ${label}`, { tone: ok ? "success" : "danger" })),
  };
}

/** Keyed by their record so Recent never mistakes one for a top-level command. */
const actions = (owner: string, rows: PaletteCommand[]) => rows.map((row) => ({ ...row, id: `${owner}:${row.id}` }));

const visit = (href: string) => () => window.location.assign(href);

function personHref(p: SearchPerson): string {
  // A person is a Contact once they have had an opportunity; before that their lead page is where the work
  // is.
  if (!p.converted && p.leadId) return `/leads/${p.leadId}`;
  return `/contacts/${p.id}`;
}

interface LeadWords {
  kind: (stage: string) => string;
  open: string;
  w: (text: string) => string;
}

function personCommand(p: SearchPerson, term: string, words: LeadWords): PaletteCommand {
  const kind = p.converted ? "Contact" : p.leadId ? words.kind(p.leadStage ?? p.leadStatus ?? "") : "Contact";
  return {
    id: `person:${p.id}`,
    group: PEOPLE,
    label: p.name,
    hint: [p.companyName ?? p.jobTitle, kind, p.openDeals ? `${p.openDeals} open` : null].filter(Boolean).join(", "),
    icon: p.converted ? <UserRound className={icon} /> : <Inbox className={icon} />,
    search: found(term),
    exact: [p.email ?? "", p.phone ?? ""].filter(Boolean),
    href: personHref(p),
    panel: () => ({
      id: `person:${p.id}`,
      title: p.name,
      placeholder: `Do something with ${p.name}…`,
      commands: actions(`person:${p.id}`, [
        { id: "open:contact", group: "Actions", label: "Open contact", icon: <UserRound className={icon} />, href: `/contacts/${p.id}` },
        ...(p.leadId
          ? [{ id: "open:lead", group: "Actions", label: words.open, icon: <Inbox className={icon} />, search: ["lead"], href: `/leads/${p.leadId}` }]
          : []),
        ...(p.companyId
          ? [{ id: "open:company", group: "Actions", label: `Open ${p.companyName ?? "company"}`, icon: <Building2 className={icon} />, href: `/companies/${p.companyId}` }]
          : []),
        {
          id: "new:deal",
          group: "Actions",
          label: words.w("New opportunity for them"),
          icon: <Plus className={icon} />,
          search: ["deal create add"],
          href: `/deals?new=1&contact=${encodeURIComponent(p.id)}`,
        },
        ...(p.email
          ? [
              { id: "email", group: "Actions", label: "Send an email", hint: p.email, icon: <Mail className={icon} />, run: visit(`mailto:${p.email}`) },
              copy("email", p.email),
            ]
          : []),
        ...(p.phone
          ? [
              ...(p.doNotCall ? [] : [{ id: "call", group: "Actions", label: "Call", hint: p.phone, icon: <Phone className={icon} />, run: visit(`tel:${p.phone}`) }]),
              copy("phone", p.phone),
            ]
          : []),
        ...(p.linkedinUrl
          ? [{ id: "linkedin", group: "Actions", label: "Open LinkedIn", icon: <ExternalLink className={icon} />, run: () => window.open(p.linkedinUrl!, "_blank", "noopener") }]
          : []),
      ]),
    }),
  };
}

function dealCommand(d: SearchDeal, term: string, w: (text: string) => string): PaletteCommand {
  const value = d.valueCentimes ? formatCentimes(d.valueCentimes, d.currency) : null;
  return {
    id: `deal:${d.id}`,
    group: w(DEALS),
    label: d.title,
    hint: [d.companyName ?? d.contactName, d.status === "open" ? d.stageName : d.status, value].filter(Boolean).join(", "),
    icon: <Kanban className={icon} />,
    search: found(term),
    href: `/deals/${d.id}`,
    panel: () => ({
      id: `deal:${d.id}`,
      title: d.title,
      commands: actions(`deal:${d.id}`, [
        { id: "open:deal", group: "Actions", label: w("Open opportunity"), icon: <Kanban className={icon} />, href: `/deals/${d.id}` },
        { id: "open:contact", group: "Actions", label: `Open ${d.contactName}`, icon: <UserRound className={icon} />, href: `/contacts/${d.contactId}` },
        ...(d.companyId
          ? [{ id: "open:company", group: "Actions", label: `Open ${d.companyName ?? "company"}`, icon: <Building2 className={icon} />, href: `/companies/${d.companyId}` }]
          : []),
      ]),
    }),
  };
}

function companyCommand(c: SearchCompany, term: string): PaletteCommand {
  const website = c.website && (/^https?:\/\//i.test(c.website) ? c.website : `https://${c.website}`);
  return {
    id: `company:${c.id}`,
    group: COMPANIES,
    label: c.name,
    hint: [c.location, c.openDeals ? `${c.openDeals} open` : null].filter(Boolean).join(", "),
    icon: <Building2 className={icon} />,
    search: found(term),
    href: `/companies/${c.id}`,
    panel: website
      ? () => ({
          id: `company:${c.id}`,
          title: c.name,
          commands: actions(`company:${c.id}`, [
            { id: "open:company", group: "Actions", label: "Open company", icon: <Building2 className={icon} />, href: `/companies/${c.id}` },
            { id: "website", group: "Actions", label: "Open website", hint: c.website!, icon: <Globe className={icon} />, run: () => window.open(website, "_blank", "noopener") },
          ]),
        })
      : undefined,
  };
}

function taskCommand(t: SearchTask, term: string): PaletteCommand {
  return {
    id: `task:${t.id}`,
    group: "Tasks",
    label: t.title,
    hint: t.dueAt ? `Due ${formatDateTime(t.dueAt)}` : undefined,
    icon: <CheckSquare className={icon} />,
    search: found(term),
    href: t.href,
  };
}

const searchRecords = (words: LeadWords): PaletteSource => async (term, signal) => {
  if (term.length < 2) return [];
  const r = await apiFetch<SearchResults>(`/api/search?q=${encodeURIComponent(term)}`, { signal });
  return [
    ...r.people.map((p) => personCommand(p, term, words)),
    ...r.deals.map((d) => dealCommand(d, term, words.w)),
    ...r.companies.map((c) => companyCommand(c, term)),
    ...r.partners.map(
      (p): PaletteCommand => ({
        id: `partner:${p.id}`,
        group: words.w(PARTNERS),
        label: p.name,
        hint: p.status,
        icon: <HeartHandshake className={icon} />,
        search: found(term),
        href: `/partners/${p.id}`,
      }),
    ),
    ...r.tasks.map((t) => taskCommand(t, term)),
  ];
};

/**
 * Leaves out every command that goes to a page nobody sees, at any depth. A command that runs something
 * rather than going somewhere stays.
 */
function withoutPages(hidden: ReadonlySet<string>) {
  const keep = (command: PaletteCommand): PaletteCommand[] => {
    const page = command.href ? pageOfPath(command.href) : undefined;
    if (page && hidden.has(page)) return [];
    const panel = command.panel;
    if (!panel) return [command];
    return [{ ...command, panel: () => { const p = panel(); return { ...p, commands: p.commands.flatMap(keep) }; } }];
  };
  return (commands: PaletteCommand[]) => commands.flatMap(keep);
}

const OPTION_LISTS = new Set(["/leads", "/deals", "/contacts", "/companies", "/partners", "/tasks"]);

export function CrmKeys({
  destinations,
  hidden = [],
  favourites = [],
  admin = false,
  onHelp,
}: {
  destinations: readonly Destination[];
  /** The "?" key opens the popover the rail carries rather than the bare shortcut sheet. */
  onHelp?: () => void;
  /** The rail has already dropped their rows. */
  hidden?: readonly string[];
  /** A group of their own when nothing is typed. */
  favourites?: readonly Favourite[];
  admin?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const t = useTranslations("leads");
  const tf = useTranslations("nav.favourites");
  const record = (f: Favourite, group: string): PaletteCommand => {
    return { id: recordCommandId(f.kind, f.recordId), group, label: f.name, hint: tf(`kinds.${f.kind}`), icon: <BrandIcon name={FAVOURITE_ICONS[f.kind]} className={icon} />, href: f.href };
  };
  const w = useRecordWords();
  const visits = useRecentRecords().map((f) => record(f, f.kind === "deal" ? w(DEALS) : f.kind === "company" ? COMPANIES : f.kind === "partner" ? w(PARTNERS) : PEOPLE));
  const onRecord = favouriteKind(pathname.split("/")[2] ?? "");
  const thisPage: PaletteCommand[] = [
    ...(OPTION_LISTS.has(pathname)
      ? [{ id: "page:options", group: "This page", label: "Options", hint: "Fields, layout, group by, sort", icon: <SlidersHorizontal className={icon} />, search: ["columns fields layout sort group view"], run: () => document.querySelector<HTMLElement>("[data-list-options]")?.click() }]
      : []),
    ...(onRecord && onRecord !== "partner"
      ? [{ id: "page:customise", group: "This page", label: "Edit layout", hint: admin ? "For you or the whole team" : "For you", icon: <LayoutTemplate className={icon} />, search: ["layout cards edit page customise"], run: () => router.push(`${pathname}?customise=1`) }]
      : []),
  ];
  const words: LeadWords = { kind: (stage) => t("palette.kind", { stage }), open: t("palette.open"), w };
  const shown = withoutPages(new Set(hidden));
  const search = searchRecords(words);
  return (
    <SuiteKeys
      destinations={destinations}
      onHelp={onHelp}
      commands={shown([
        ...favourites.map((f) => ({ ...record(f, "Favourites"), trailing: <Star className="size-3.5 text-warning-600" fill="currentColor" aria-hidden /> })),
        ...thisPage,
        { id: "new:lead", group: "Create", label: t("new.title"), icon: <UserPlus className={icon} />, search: ["lead person contact create add"], href: "/leads?new=1" },
        { id: "new:deal", group: "Create", label: w("New opportunity"), icon: <Plus className={icon} />, search: ["deal create add"], href: "/deals?new=1" },
        { id: "new:task", group: "Create", label: "New task", icon: <CheckSquare className={icon} />, search: ["todo reminder follow up create add"], href: "/tasks?new=1" },
        { id: "new:company", group: "Create", label: "New company", icon: <Building2 className={icon} />, search: ["account organisation create add"], href: "/companies?new=1" },
        { id: "import", group: "Create", label: "Import a spreadsheet", icon: <Upload className={icon} />, search: ["csv upload leads people contacts companies accounts tasks notes"], href: "/import" },
        ...visits,
      ])}
      sources={[async (term, signal) => shown(await search(term, signal))]}
      groups={["Favourites", "This page", "Create", PEOPLE, w(DEALS), COMPANIES]}
      // The visits show through Recent, not again under their kind.
      idleHidden={[PEOPLE, w(DEALS), COMPANIES, w(PARTNERS)]}
      idleLimit={{ Create: 4 }}
      scopes={[
        { prefix: "@", label: PEOPLE, groups: [PEOPLE] },
        { prefix: "#", label: w(DEALS), groups: [w(DEALS)] },
      ]}
      shortcuts={[
        {
          title: "Search",
          rows: [
            { keys: ["@"], label: "Start a search with it to find only people" },
            { keys: ["#"], label: w("Start a search with it to find only opportunities") },
          ],
        },
      ]}
      recentKey="fennec:palette-recent"
      placeholder={w("Search people, opportunities, companies, or run a command…")}
      navigate={(href) => router.push(href)}
    />
  );
}
