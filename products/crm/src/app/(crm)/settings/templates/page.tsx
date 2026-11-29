import { and, asc, eq } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { Braces, FileText, Mail, Pencil } from "lucide-react";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { brands, emailTemplates, language as templateLanguage } from "@/db/schema";
import { ResponsiveModal } from "@/components/responsive-modal";
import { ListFilterBar } from "@/components/list-filter-bar";
import { FilterMenu } from "@brand/react/Filter";
import { Badge, LinkButton, Table, Td, Th } from "@/components/ui";
import { Popup } from "@/components/popup";
import { EmptyState } from "@brand/react/feedback";
import { SettingsPageHeader, SettingsSection, SettingsStack } from "../components";
import { TemplateEditor } from "./template-editor";
import { TemplateCreateForm } from "./template-create-form";

export const dynamic = "force-dynamic";

export default async function TemplatesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const language = (templateLanguage.enumValues as readonly string[]).includes(String(params.language))
    ? (params.language as (typeof templateLanguage.enumValues)[number])
    : undefined;
  const state = params.state === "active" || params.state === "inactive" ? params.state : undefined;
  const filtered = Boolean(language || state);

  const [, t, tc, tp, templates, brandRows, languages] = await Promise.all([
    requireUser(),
    getTranslations("settings.templates"),
    getTranslations("common"),
    getTranslations("settings.pages"),
    db
      .select()
      .from(emailTemplates)
      .where(
        and(
          language ? eq(emailTemplates.language, language) : undefined,
          state ? eq(emailTemplates.isActive, state === "active") : undefined,
        ),
      )
      .orderBy(asc(emailTemplates.slug), asc(emailTemplates.language)),
    db.select().from(brands).orderBy(asc(brands.createdAt)),
    db
      .selectDistinct({ language: emailTemplates.language })
      .from(emailTemplates)
      .orderBy(asc(emailTemplates.language)),
  ]);

  // No `.filter()` on the groups any more. A brand with no templates used to
  // vanish, so a fresh workspace rendered the header, the variable hints and
  // then blank space — which reads as broken rather than as empty, and never
  // said WHICH brand was missing templates.
  const byBrand = brandRows.map((brand) => ({
    brand,
    templates: templates.filter((row) => row.brandId === brand.id),
  }));

  const variables = [
    "{{firstName}}",
    "{{fullName}}",
    "{{companyName}}",
    "{{dealTitle}}",
    "{{brandName}}",
    "{{senderName}}",
  ];

  return (
    <div>
      <SettingsPageHeader
        icon={Mail}
        title={tp("templatesTitle")}
        description={tp("templatesDescription")}
        actions={
          brandRows.length > 0 ? (
            <ResponsiveModal
              triggerLabel="New template"
              title="New template"
              description="Create an email template for a brand."
              size="xl"
            >
              <TemplateCreateForm brands={brandRows.map((b) => ({ id: b.id, name: b.name }))} />
            </ResponsiveModal>
          ) : null
        }
      />
      {/* The variables a subject or body can use, as a note over the list. */}
      <div className="mb-5 rounded-xl border border-border border-l-2 border-l-[var(--fx-accent)] bg-[var(--fx-surface)] px-4 py-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Braces className="size-4 shrink-0 text-[var(--fx-accent-ink)]" aria-hidden="true" />
          <p className="text-xs leading-relaxed text-muted-foreground">{t("intro")}</p>
          <div className="flex flex-wrap gap-1.5">
            {variables.map((variable) => (
              <code key={variable} className="rounded-md border border-border bg-secondary/50 px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                {variable}
              </code>
            ))}
          </div>
        </div>
      </div>
      <ListFilterBar
        trailing={
          filtered ? (
            <LinkButton href="/settings/templates" size="sm">
              {tc("clearFilters")}
            </LinkButton>
          ) : null
        }
      >
        <FilterMenu
          submitOnChange
          label={tc("filter")}
          clearLabel={tc("clearFilters")}
          defaultValue={{ language: language ?? "", state: state ?? "" }}
          facets={[
            {
              name: "language",
              label: t("filterLanguage"),
              anyLabel: t("allLanguages"),
              options: languages.map((l) => l.language),
            },
            {
              name: "state",
              label: t("filterState"),
              anyLabel: t("anyState"),
              options: [
                { value: "active", label: t("active") },
                { value: "inactive", label: t("stateInactive") },
              ],
            },
          ]}
        />
      </ListFilterBar>

      <SettingsStack>
        {byBrand.map(({ brand, templates: brandTemplates }) => (
          <SettingsSection
            key={brand.id}
            title={brand.name}
            description={t("brandLine", { count: brandTemplates.length })}
            flush
          >
            {brandTemplates.length === 0 ? (
              <div className="p-5">
                <EmptyState
                  bare
                  headingLevel={3}
                  title={filtered ? t("brandNoMatch") : t("brandEmpty")}
                  hint={filtered ? t("brandNoMatchHint") : t("brandEmptyHint")}
                />
              </div>
            ) : (
              <Table className="fx-table-stack table-fixed">
                <thead>
                  <tr>
                    <Th>{t("template")}</Th>
                    <Th className="w-[12%]">{t("language")}</Th>
                    <Th className="fx-col-secondary w-[10%]">{t("version")}</Th>
                    <Th className="w-[14%]">{t("filterState")}</Th>
                    <Th className="w-24">
                      <span className="sr-only">{tc("edit")}</span>
                    </Th>
                  </tr>
                </thead>
                <tbody>
                  {brandTemplates.map((row) => (
                    <tr key={row.id}>
                      <Td className="fx-cell-primary">
                        <span className="flex min-w-0 items-center gap-3">
                          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--fx-accent-soft)] text-[var(--fx-accent-ink)]">
                            <FileText className="size-4" aria-hidden />
                          </span>
                          <span className="min-w-0">
                            <span className={row.isActive ? "block font-medium text-foreground sm:truncate" : "block font-medium text-muted-foreground sm:truncate"}>{row.name}</span>
                            <span className="fx-cell-sub max-sm:hidden" title={row.subject}>
                              <code className="font-mono text-[11px]">{row.slug}</code> · {row.subject}
                            </span>
                          </span>
                        </span>
                      </Td>
                      <Td>
                        <Badge tone="outline">{row.language.toUpperCase()}</Badge>
                      </Td>
                      <Td className="fx-col-secondary text-xs text-muted-foreground tabular-nums">v{row.version}</Td>
                      <Td>
                        <Badge tone={row.isActive ? "good" : "warning"} className="fx-chip-dot">
                          {row.isActive ? t("active") : t("stateInactive")}
                        </Badge>
                      </Td>
                      {/* Not text-right: the dialog inherits the cell's alignment. */}
                      <Td className="fx-cell-end">
                        <div className="flex justify-end">
                          <Popup
                            icon={<Pencil className="size-3.5" aria-hidden />}
                            label={tc("edit")}
                            title={t("editTitle", { name: row.name })}
                            description={t("editHint", { slug: row.slug, language: row.language.toUpperCase() })}
                            dialogSize="lg"
                          >
                            <TemplateEditor
                              brand={{ name: brand.name, fromName: brand.fromName, fromEmail: brand.fromEmail }}
                              template={{
                                id: row.id,
                                slug: row.slug,
                                name: row.name,
                                language: row.language,
                                subject: row.subject,
                                bodyHtml: row.bodyHtml,
                                version: row.version,
                                isActive: row.isActive,
                              }}
                            />
                          </Popup>
                        </div>
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </SettingsSection>
        ))}
      </SettingsStack>
    </div>
  );
}
