import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ArrowUpRight, Building2, Database, Inbox, Kanban, Users } from "lucide-react";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { listFields } from "@/modules/data-model/service";
import { CUSTOMIZABLE } from "@/modules/data-model/catalog";
import { getSettings } from "@/modules/settings/registry";
import { recordLayout } from "@/modules/settings/record-cards";
import { Badge, Table, Td, Th } from "@/components/ui";
import { AddFieldButton } from "@/components/add-field";
import { SettingsPageHeader, SettingsSection, SettingsStack } from "../components";

export const dynamic = "force-dynamic";

// Each record type's Customize page and its list.
const PAGES = {
  lead: { segment: "leads", list: "/leads", icon: Inbox },
  contact: { segment: "contacts", list: "/contacts", icon: Users },
  company: { segment: "companies", list: "/companies", icon: Building2 },
  deal: { segment: "deals", list: "/deals", icon: Kanban },
} as const;

/**
 * Settings → Data model (Corwin: "Customize reads as one place", after
 * Twenty's Data model page): every record type with its fields counted, the
 * team's own and the hidden ones, the record page's cards switched off, and
 * the way into each. Read from `listFields`, as `list_fields` answers an
 * agent. Every member reads it; an admin adds a field from here too.
 */
export default async function DataModelPage() {
  const [user, model, settings, tt, tp] = await Promise.all([
    requireUser(),
    listFields(db),
    getSettings(db),
    getTranslations("settings.tabs"),
    getTranslations("settings.pages"),
  ]);
  const admin = user.role === "admin";
  const rows = model.filter((o) => (CUSTOMIZABLE as readonly string[]).includes(o.object));

  return (
    <div>
      <SettingsPageHeader icon={Database} title={tt("dataModel")} description={tp("dataModelDescription")} />
      <SettingsStack>
        <SettingsSection
          title="Record types"
          description="What each record holds. Open one to hide built-in fields, add and order your own, and lay out its page. Lists and record pages also offer this in place: the Options menu, a column's ⋯ and the Fields card."
          flush
        >
          <Table className="fx-table-stack table-fixed">
            <thead>
              <tr>
                <Th className="w-[24%]">Record type</Th>
                <Th className="w-[12%]">Built-in</Th>
                <Th className="w-[12%]">Your own</Th>
                <Th className="w-[12%]">Hidden</Th>
                <Th className="w-[14%]">Page cards off</Th>
                <Th>Open</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((o) => {
                const page = PAGES[o.object as keyof typeof PAGES];
                const Icon = page.icon;
                const builtin = o.fields.filter((f) => f.builtin);
                const own = o.fields.filter((f) => !f.builtin && !f.archived);
                const hidden = builtin.filter((f) => f.hidden).length + o.fields.filter((f) => f.archived).length;
                const off = recordLayout(settings.recordLayout, o.object as keyof typeof PAGES).off.length;
                const base = `/settings/customize/${page.segment}`;
                return (
                  <tr key={o.object} data-object={o.object}>
                    <Td className="fx-cell-primary">
                      <Link href={base} className="row-link inline-flex items-center gap-2 font-medium text-foreground hover:text-accent-700">
                        <Icon className="size-4 text-muted-foreground" aria-hidden />
                        {o.label}
                      </Link>
                    </Td>
                    <Td data-label="Built-in" className="tabular-nums">{builtin.length}</Td>
                    <Td data-label="Your own">
                      {own.length > 0 ? <Badge tone="accent">{own.length}</Badge> : <span className="text-muted-foreground">None yet</span>}
                    </Td>
                    <Td data-label="Hidden" className="tabular-nums text-muted-foreground">{hidden}</Td>
                    <Td data-label="Page cards off" className="tabular-nums text-muted-foreground">{off}</Td>
                    <Td>
                      <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-medium">
                        <Link href={base} className="text-accent-700 hover:underline">Fields</Link>
                        {/* The page's layout is edited on the page (Corwin): open a record, then Edit layout. */}
                        <Link href={page.list} title="Open a record and press Edit layout" className="text-accent-700 hover:underline">Layout, on the page</Link>
                        <Link href={page.list} className="inline-flex items-center gap-0.5 text-accent-700 hover:underline">
                          The list<ArrowUpRight className="size-3" aria-hidden />
                        </Link>
                        {admin ? <AddFieldButton entity={o.object as keyof typeof PAGES} noun={o.label.toLowerCase()} variant="link" label="Add field" /> : null}
                      </span>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </SettingsSection>
      </SettingsStack>
    </div>
  );
}
