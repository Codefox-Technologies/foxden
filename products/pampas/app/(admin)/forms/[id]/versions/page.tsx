import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { Person } from "@/packages/brand/react/Avatar";
import { Chip } from "@/packages/brand/react/controls";
import { PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand, ScopeLine } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { RowActions } from "@/packages/brand/react/RowActions";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { db } from "@/lib/db/client";
import { auditEvents, forms, formVersions, responses, users } from "@/lib/db/schema";
import { restoreVersionAction, withdrawVersionAction } from "@/app/(admin)/forms/actions";
import { Glance, GlanceList, GlanceRow, PAGE_WIDTH, PageBody } from "../page-frame";

export const metadata: Metadata = { title: "Versions" };

export const dynamic = "force-dynamic";

/** Who published each version, by number, from the publish audit rows: a version row does not keep its author. */
async function publishers(formId: string): Promise<Map<number, string>> {
  const rows = await db
    .select({ version: sql<number>`(${auditEvents.meta}->>'version')::int`, actorType: auditEvents.actorType, email: users.email, name: users.name })
    .from(auditEvents)
    // An MCP publish names the user the gateway's token named (`mcpActor`), by name.
    .leftJoin(users, and(inArray(auditEvents.actorType, ["user", "mcp"]), eq(users.id, auditEvents.actorId)))
    .where(and(eq(auditEvents.action, "form.publish"), eq(auditEvents.targetId, formId)));
  const byVersion = new Map<number, string>();
  for (const row of rows) {
    const who = row.actorType === "mcp" ? row.name ?? "An agent" : row.email ?? (row.actorType === "user" ? "A removed user" : row.actorType === "apiKey" ? "An API key" : null);
    if (row.version !== null && who) byVersion.set(row.version, who);
  }
  return byVersion;
}

export default async function VersionsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requirePageUser(`/forms/${id}/versions`);
  const [form] = await db.select({
    publishedVersionId: forms.publishedVersionId,
    updatedAt: forms.updatedAt,
  }).from(forms).where(eq(forms.id, id)).limit(1);
  if (!form) notFound();

  const [versions, publishedBy] = await Promise.all([
    db.select({
      id: formVersions.id,
      number: formVersions.number,
      publishedAt: formVersions.publishedAt,
      withdrawnAt: formVersions.withdrawnAt,
      fields: sql<number>`jsonb_array_length(${formVersions.definition}->'fields')::int`,
      // As every other count: submitted or edited, not a draft, not deleted, not a test.
      responseCount: sql<number>`count(${responses.id}) filter (where ${responses.testMode} = false and ${responses.status} in ('submitted', 'edited') and ${responses.deletedAt} is null)::int`,
    })
      .from(formVersions)
      .leftJoin(responses, eq(responses.versionId, formVersions.id))
      .where(eq(formVersions.formId, id))
      .groupBy(formVersions.id)
      .orderBy(desc(formVersions.number)),
    publishers(id),
  ]);
  // A withdrawn live version takes no answers, so nothing is live (withdrawing it closed the form).
  const current = versions.find((version) => version.id === form.publishedVersionId && version.withdrawnAt === null);
  const withdrawn = versions.filter((version) => version.withdrawnAt !== null).length;
  const answered = versions.reduce((sum, version) => sum + version.responseCount, 0);
  const currentBy = current ? publishedBy.get(current.number) : undefined;

  const sentence = versions.length === 0
    ? "Nothing published yet."
    : `${versions.length} published ${versions.length === 1 ? "version" : "versions"}${current ? `; version ${current.number} is live` : "; none is live"}${withdrawn ? `, ${withdrawn} withdrawn` : ""}.`;

  return (
    <>
      <HeadBand maxWidth={PAGE_WIDTH}>
        <PageHeader title="Versions" description={sentence} />
        <ScopeLine icon={<Icon name="history" />} scope="Every published version">
          , newest first. A version never changes once published; its responses are the submitted ones, without drafts, tests or deleted ones.
        </ScopeLine>
      </HeadBand>

      <PageBody
        asideTitle="Versions at a glance"
        aside={<>
          <Glance
            fox
            title="Live now"
            figure={current ? `Version ${current.number}` : "Nothing live"}
            subtitle={current
              ? "What respondents see when they open the link."
              : versions.length ? "The live version was withdrawn. Publish from the builder to open the form again." : "Publish the working copy from the builder to make v1."}
          >
            {current ? (
              <GlanceList label="The live version">
                <GlanceRow label="Published"><LocalTime at={current.publishedAt} format="relative" /></GlanceRow>
                {currentBy ? <GlanceRow label="By">{currentBy}</GlanceRow> : null}
                <GlanceRow label="Fields">{current.fields}</GlanceRow>
                <GlanceRow label="Responses">{current.responseCount}</GlanceRow>
              </GlanceList>
            ) : null}
          </Glance>
          <Glance title="History" count={versions.length}>
            <GlanceList label="Version history">
              <GlanceRow label="Withdrawn">{withdrawn}</GlanceRow>
              <GlanceRow label="Responses, all versions">{answered}</GlanceRow>
              <GlanceRow label="Working copy edited"><LocalTime at={form.updatedAt} format="relative" /></GlanceRow>
            </GlanceList>
          </Glance>
          <Glance title="Restore and withdraw">
            <p className="pmps-glance-note">
              Restore copies a version back into the working copy; nothing changes for respondents until you
              publish again. Withdraw stops a version taking answers at once, even from someone part-way through.
            </p>
          </Glance>
        </>}
      >
        <Table caption="Published versions" stack="line">
          <THead>
            <Tr>
              <Th>Version</Th>
              <Th>Published</Th>
              <Th numeric>Fields</Th>
              <Th numeric>Responses</Th>
              <Th aria-label="Actions" />
            </Tr>
          </THead>
          <TBody>
            {versions.map((version) => {
              const who = publishedBy.get(version.number);
              return (
                <Tr key={version.id}>
                  <Td>
                    <IdentCell
                      title={`Version ${version.number}`}
                      mark={version.id === form.publishedVersionId ? <Chip size="sm" tone="quiet" icon={<Icon name="circle-dot" size={12} />}>Current</Chip> : undefined}
                      flags={version.withdrawnAt ? <Chip size="sm" tone="quiet" icon={<Icon name="ban" size={12} />}>Withdrawn</Chip> : undefined}
                    />
                  </Td>
                  <Td>
                    <span className="flex flex-wrap items-center gap-x-2">
                      <LocalTime at={version.publishedAt} format="datetime" />
                      {who ? <>by {who.includes("@") ? <Person name={who} size="xs" /> : who}</> : null}
                    </span>
                  </Td>
                  <Td numeric>{version.fields}</Td>
                  <Td numeric>{version.responseCount}</Td>
                  <Td>
                    <RowActions
                      label={`Actions for version ${version.number}`}
                      actions={[
                        {
                          label: "Restore into working copy",
                          icon: <Icon name="rotate-ccw" />,
                          run: restoreVersionAction.bind(null, id, version.id),
                          confirm: {
                            title: `Restore v${version.number}?`,
                            message: `This overwrites unsaved working changes with v${version.number}. The published version is not changed until you publish again.`,
                            confirmLabel: `Restore v${version.number}`,
                            tone: "primary",
                          },
                          done: `Restored v${version.number} into the working copy`,
                        },
                        {
                          label: "Withdraw",
                          icon: <Icon name="ban" />,
                          tone: "danger",
                          hidden: version.withdrawnAt !== null,
                          run: withdrawVersionAction.bind(null, id, version.id),
                          confirm: {
                            title: `Withdraw v${version.number}?`,
                            message: `This is immediate: anyone part-way through v${version.number} can no longer submit what they have filled in.`,
                            confirmLabel: `Withdraw v${version.number}`,
                          },
                          done: `Withdrew v${version.number}`,
                        },
                      ]}
                    />
                  </Td>
                </Tr>
              );
            })}
            {versions.length === 0 ? (
              <TableEmpty columns={5} fox="stretch" title="No versions yet" hint="Publish the working copy to create v1." />
            ) : null}
          </TBody>
        </Table>
      </PageBody>
    </>
  );
}
