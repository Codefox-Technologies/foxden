import Link from "next/link";
import { personLabel } from "@/lib/guest-label";
import type { ReactNode } from "react";
import DocumentActions from "@/components/dashboard/DocumentActions";
import { eq } from "drizzle-orm";
import styles from "@/components/dashboard/dashboard.module.css";
import { UseTemplateDialog } from "@/components/dashboard/UseTemplateForm";
import VisibilityControl from "@/components/dashboard/VisibilityControl";
import { VISIBILITY_FIELD } from "@codefox/shared/access";
import { codesCannotArrive, env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import type { getDocumentDetail } from "@/lib/documents/queries";
import { isParticipantRole } from "@/lib/documents/roles";
import { inUseWords, roleSummaries } from "@/lib/documents/template-view";
import { templateUsage } from "@/lib/documents/templates";
import { visibilityOf } from "@/lib/documents/visibility";
import { Person } from "@/packages/brand/react/Avatar";
import { CardBody, CardHeader, SubHead } from "@/packages/brand/react/Card";
import { Card, Chip } from "@/packages/brand/react/controls";
import { FactsStrip } from "@/packages/brand/react/FactsStrip";
import { EmptyState, PageHeader } from "@/packages/brand/react/feedback";
import { CopyField } from "@/packages/brand/react/copy";
import { HeadBand } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { DetailLayout } from "@/packages/brand/react/Layouts";
import { Alert } from "@/packages/brand/react/Notice";
import { personHueMap } from "@/packages/brand/react/person-hues";
import { TemplateKind, TemplatePages, TemplateRoles } from "./TemplateParts";
import { withBasePath } from "@codefox/shared/http/base-path.ts";
import { mailSetupInAdmin } from "@/lib/config/in-admin";
import MailOffHowTo from "@/components/dashboard/MailOffHowTo";

type Detail = NonNullable<Awaited<ReturnType<typeof getDocumentDetail>>>;

/** One en-GB date, as the document page writes it, without the clock: a template's dates are days. */
const day = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * A template's own page (a record, canon 4.1): what it is and whether it is
 * ready, its pages with every field where it sits in its role's colour, its
 * roles with their fields, how much it has been used, and "Use this template"
 * as the one primary. Bulk send and the builder are secondaries; a template
 * that is not ready yet has the builder as its primary instead.
 */
export default async function TemplateView({
  detail,
  viewerId,
  onPlayground,
  canAct,
  canRemove,
  archivedNote,
}: {
  detail: Detail;
  viewerId: string;
  onPlayground: boolean;
  /** The ladder's answer (requireDocAccess): may this viewer archive or delete it. */
  canAct: boolean;
  /** Its owner's or a manager's (`canRemoveDocument`): only they are offered Delete. */
  canRemove: boolean;
  /** Set when it is archived (0039): the page is then read-only, and it can't be used until restored. */
  archivedNote: ReactNode;
}) {
  const { doc, recipients, fields } = detail;
  const roles = roleSummaries(recipients, fields, doc.ordering);
  const unfinished = roles.filter((r) => r.missingFields);
  const ready = roles.length > 0 && unfinished.length === 0;
  const participants = roles.filter((r) => isParticipantRole(r.role)).length;

  // Documents made from it: instantiate stamps templateId on each (bulk and
  // direct-link rows too), so this counts every way it has been used. The
  // same count is what Archive and Delete say first (`inUseWords`).
  const [usage, [owner]] = await Promise.all([
    templateUsage(db, [doc.id]).then((byId) => byId.get(doc.id)),
    doc.ownerId
      ? db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, doc.ownerId)).limit(1)
      : Promise.resolve([]),
  ]);

  // One surface, one hue per person (canon 7.9): the roles first, so they
  // keep theirs, then the owner.
  const hueMap = personHueMap([...roles.map((r) => ({ id: r.id })), ...(owner ? [{ id: owner.email }] : [])]);
  const hues = Object.fromEntries(roles.map((r) => [r.id, hueMap.get(r.id)!]));
  const directLink = doc.directLinkSlug ? `${env().BASE_URL}/s/${doc.directLinkSlug}` : null;
  const mailOff = directLink !== null && codesCannotArrive();

  const facts = [
    owner && { label: "Owner", value: <Person name={personLabel(owner.name, owner.email)} hue={hueMap.get(owner.email)} size="xs" /> },
    {
      label: "Roles",
      value: roles.length,
      figure: true,
      sub: participants > 1 ? (doc.ordering === "sequential" ? "signing in order" : "signing in parallel") : undefined,
    },
    { label: "Fields", value: fields.length, figure: true, sub: `on ${plural(doc.pageCount ?? 0, "page")}` },
    {
      label: "Documents made from it",
      value: usage?.drawn ?? 0,
      figure: true,
      sub: usage?.lastAt ? `last on ${day(usage.lastAt)}` : "not used yet",
    },
    { label: "Created", value: day(doc.createdAt) },
  ].filter((f) => !!f);

  const builderHref = `/documents/${doc.id}/builder?kind=template`;
  const missing =
    roles.length === 0
      ? "It has no roles yet. Add who signs and place their fields in the builder."
      : `${unfinished.map((r) => r.roleName).join(", ")} ${unfinished.length === 1 ? "has" : "have"} nothing to fill yet. Place ${
          unfinished.length === 1 ? "a required field" : "a required field for each"
        } in the builder.`;

  return (
    <main className={styles.main}>
      <TemplateKind />
      <HeadBand composition="record" className={styles.band}>
        <PageHeader
          back={archivedNote ? { href: "/documents/archive", label: "Archive" } : { href: "/documents?kind=template", label: "Templates" }}
          title={doc.title}
          state={<Chip icon={<Icon name="layout-template" />}>Template</Chip>}
          description={
            ready
              ? "Every draft made from it starts with these pages, roles and fields."
              : "Not ready to use yet: finish it in the builder."
          }
          actions={
            archivedNote ? undefined : ready ? (
              <>
                <UseTemplateDialog
                  templateId={doc.id}
                  defaultTitle={doc.title}
                  roles={roles.map((r) => ({ roleName: r.roleName, duty: r.duty }))}
                />
                <Link href={builderHref} className="fx-btn">
                  Edit template
                </Link>
                {!onPlayground && (
                  <Link href={`/documents/${doc.id}/bulk`} className="fx-btn">
                    Bulk send
                  </Link>
                )}
                {canAct && <DocumentActions docId={doc.id} title={doc.title} status={doc.status} kind={doc.kind} canRemove={canRemove} inUse={inUseWords(usage)} />}
              </>
            ) : (
              <>
                <Link href={builderHref} className="fx-btn fx-btn-primary">
                  Finish template
                </Link>
                {canAct && <DocumentActions docId={doc.id} title={doc.title} status={doc.status} kind={doc.kind} canRemove={canRemove} inUse={inUseWords(usage)} />}
              </>
            )
          }
        />
        <FactsStrip items={facts} />
      </HeadBand>

      <DetailLayout
        asideTitle="Roles and sharing"
        asideTitleHidden
        main={
          <div className={styles.recordStack}>
            {archivedNote}
            {!ready && !archivedNote && (
              <Alert data-testid="template-not-ready" tone="warning" live="off" icon={<Icon name="alert" />} title="Not ready to use">
                {missing}
              </Alert>
            )}
            <Card>
              <CardHeader
                title="Pages"
                count={doc.pageCount ?? 0}
                actions={
                  <a href={withBasePath(`/api/documents/${doc.id}/pdf`)} className="fx-btn fx-btn-sm">
                    Download original
                  </a>
                }
              />
              <CardBody size="sm">
                <TemplatePages
                  docId={doc.id}
                  title={doc.title}
                  hues={hues}
                  fields={fields.map((f) => ({
                    id: f.id,
                    recipientId: f.recipientId,
                    type: f.type,
                    page: f.page,
                    x: f.x,
                    y: f.y,
                    w: f.w,
                    h: f.h,
                    required: f.required,
                    label: f.label,
                  }))}
                />
              </CardBody>
            </Card>
          </div>
        }
        aside={
          <>
            <Card id="roles">
              <CardHeader title="Roles" count={roles.length} subtitle="Each colour marks that role's fields on the pages." />
              <CardBody size="sm">
                {roles.length > 0 ? (
                  <TemplateRoles roles={roles} hues={hues} />
                ) : (
                  <EmptyState
                    bare
                    moment={false}
                    headingLevel={3}
                    title="No roles yet"
                    hint="Add who signs, approves or gets a copy, and where each signs."
                    action={
                      archivedNote ? undefined : (
                        <Link href={builderHref} className="fx-btn fx-btn-sm">
                          Open the builder
                        </Link>
                      )
                    }
                  />
                )}
              </CardBody>
            </Card>

            {directLink && (
              <Card>
                <CardHeader
                  title="Direct link"
                  subtitle="Anyone with this link gives their own name and signs a copy of their own."
                />
                <CardBody size="sm">
                  {mailOff && (
                    <Alert data-testid="direct-link-mail-off" tone="warning" live="off" title="Mail is off: nobody can sign from this link yet">
                      Each visitor proves their address with a code Corsac emails them, and this server does not send
                      email. <MailOffHowTo adminHref={mailSetupInAdmin()} />
                    </Alert>
                  )}
                  <CopyField label="Direct link" value={directLink} />
                </CardBody>
              </Card>
            )}

            {/* Who can see it, for the owner only; a template has no named
                readers or view link (those are for a real document). */}
            {doc.ownerId === viewerId && !onPlayground && !archivedNote && (
              <Card aria-labelledby="sharing-title">
                <CardHeader title={<span id="sharing-title">{VISIBILITY_FIELD.columnLabel}</span>} />
                <CardBody size="sm">
                  <SubHead>{VISIBILITY_FIELD.label}</SubHead>
                  <VisibilityControl documentId={doc.id} value={visibilityOf(doc)} template />
                </CardBody>
              </Card>
            )}
          </>
        }
      />
    </main>
  );
}
