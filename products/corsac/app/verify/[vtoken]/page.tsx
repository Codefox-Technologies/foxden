import type { Metadata } from "next";
import { personLabel, shownAddress } from "@/lib/guest-label";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { formatDate, formatDateTime } from "@codefox/shared/format";
import { CodefoxByline } from "@/packages/brand/react/Lockup";
import { PUBLIC_COLUMN, PublicPage } from "@/components/brand/BrandScreen";
import { OrgFoot, OrgMark } from "@/components/brand/OrgBrand";
import pub from "@/app/public-pages.module.css";
import { statusChipLabel, statusChipTone } from "@/components/dashboard/status";
import { clientIp } from "@/lib/auth/request-guard";
import { brandStyle, getBranding } from "@/lib/branding";
import { db } from "@/lib/db/client";
import type { DocumentStatus } from "@/lib/lifecycle";
import { playgroundOn } from "@/lib/playground";
import { loadVerifyView, type VerifyView, vtokenRateLimited } from "@/lib/seal/verify";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { CodeBlock } from "@/packages/brand/react/CodeBlock";
import { buttonClass, Card, Chip, type ChipTone } from "@/packages/brand/react/controls";
import { FactsStrip } from "@/packages/brand/react/FactsStrip";
import { PageHeader } from "@/packages/brand/react/feedback";
import { Facts, HeadBand } from "@/packages/brand/react/Frame";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { Alert } from "@/packages/brand/react/Notice";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { Timeline, TimelineEvent } from "@/packages/brand/react/Timeline";
import { type SealTone, verdictOf } from "./VerificationSeal";
import styles from "./verify.module.css";
import { withBasePath } from "@codefox/shared/http/base-path.ts";

export const metadata: Metadata = { title: "Verify document" };

// Every load records evidence (access_log) — never prerender or cache.
export const dynamic = "force-dynamic";

/** en-GB, in UTC: the evidence is recorded in UTC, and every printed time says so. */
const utc = (d: Date) => `${formatDateTime(d, { timeZone: "UTC" })} UTC`;

function eventLabel(type: string): string {
  const label = type.replaceAll("_", " ");
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** Tone on outcomes only (canon §8): a step that finished the work, or one that ended it. */
const OUTCOME: Record<string, "success" | "danger"> = {
  recipient_completed: "success",
  completed: "success",
  sealed: "success",
  declined: "danger",
  voided: "danger",
  expired: "danger",
};

const STATUS_ICON: Record<DocumentStatus, IconName> = {
  draft: "file",
  pending: "send",
  completed: "check-circle",
  declined: "x-circle",
  voided: "ban",
  expired: "hourglass",
};

/**
 * The lifecycle chip. A document can be `completed` and still fail
 * verification — when it does, nothing on the page is allowed to read
 * affirmatively, so the chip drops to quiet rather than sitting green
 * beside a failed verdict.
 */
function statusTone(status: VerifyView["status"], tone: SealTone): ChipTone {
  return tone === "danger" && status === "completed" ? "quiet" : statusChipTone(status);
}

const VERDICT_TONE = {
  certified: "success",
  warning: "warning",
  danger: "danger",
  neutral: "info",
} as const;

const TIMESTAMP_COPY: Record<VerifyView["timestampStatus"], string> = {
  timestamped: "An RFC 3161 trusted timestamp is applied (artifact revision 2).",
  pending: "A trusted timestamp is being obtained. The sealed artifact will gain revision 2.",
  failed: "Sealed without trusted timestamp.",
  none: "No trusted timestamp applies to this document.",
};

/** The timestamp's standing, for the verdict's evidence list. */
const TIMESTAMP_CHIP: Record<VerifyView["timestampStatus"], { label: string; ok: boolean } | null> =
  {
    timestamped: { label: "Trusted timestamp applied", ok: true },
    failed: { label: "No trusted timestamp", ok: false },
    pending: null,
    none: null,
  };

/** One piece of evidence: a word and an icon, success or danger (canon §6). */
function Evidence({ ok, children }: { ok: boolean; children: string }) {
  return (
    <li>
      <Chip
        tone={ok ? "success" : "danger"}
        icon={<Icon name={ok ? "check-circle" : "x-circle"} size={14} />}
      >
        {children}
      </Chip>
    </li>
  );
}

/**
 * Public verification page (spec §6): no auth — the vtoken IS the
 * entitlement; it lives on the certificate and its QR code, so holders
 * are entitled parties. Shows actor identity in the timeline but never
 * IP/UA — the full evidence bytes live in the chain export download.
 *
 * A record (canon §4.1): the document's name and state chip in the head
 * band with its key facts, then the verdict, then the working.
 */
export default async function VerifyPage({ params }: { params: Promise<{ vtoken: string }> }) {
  const { vtoken } = await params;
  const h = await headers();
  const ip = clientIp(h);
  // A page cannot set a status code; the byte-serving routes are the real
  // cost and they hard-429. This keeps the page itself off the database.
  if (vtokenRateLimited(ip)) {
    return (
      <PublicPage label="Document verification">
        <HeadBand composition="record" maxWidth={PUBLIC_COLUMN}>
          <PageHeader
            title="Too many requests"
            description="This verification link has been opened too often from your network. Wait a minute and reload."
          />
        </HeadBand>
      </PublicPage>
    );
  }
  const view = await loadVerifyView(db, vtoken, {
    ip,
    userAgent: h.get("user-agent") ?? undefined,
  });
  if (!view) notFound();

  const branding = await getBranding(db);
  const verdict = verdictOf(view);
  const timestampChip = TIMESTAMP_CHIP[view.timestampStatus];
  const completedAt = view.events.find((e) => e.type === "completed")?.ts;
  const sealed = view.revisions.find((r) => r.revision === 1);

  return (
    // The shipped lockup, or the organisation's own mark when it set one.
    <PublicPage
      label="Document verification"
      mark={
        branding && (branding.logoUrl || branding.name) ? (
          <OrgMark branding={branding} />
        ) : undefined
      }
      style={brandStyle(branding)}
    >
      <HeadBand composition="record" maxWidth={PUBLIC_COLUMN}>
        <PageHeader
          title={view.title}
          state={
            <Chip
              data-testid="verify-status"
              tone={statusTone(view.status, verdict.tone)}
              icon={<Icon name={STATUS_ICON[view.status]} size={14} />}
            >
              {statusChipLabel(view.status)}
            </Chip>
          }
        />
        <FactsStrip
          items={[
            { label: "Document", value: <code className={styles.mono}>{view.documentId}</code> },
            {
              label: "Signing finished",
              value: completedAt ? formatDate(completedAt, { timeZone: "UTC" }) : "Not yet",
            },
            { label: "Sealed", value: sealed ? utc(sealed.createdAt) : "Not yet" },
            {
              label: "Audit trail",
              value: `${view.events.length} ${view.events.length === 1 ? "event" : "events"}`,
              sub: "hash-chained",
            },
          ]}
        />
      </HeadBand>

      <main className={pub.main}>
        {/* The verdict: the sentence, and the evidence that backs it.
            Everything below it is the working. */}
        <Alert tone={VERDICT_TONE[verdict.tone]} title={verdict.headline} live="off" role="note">
          <p className={styles.verdictDetail}>{verdict.detail}</p>
          <ul className={styles.evidence} aria-label="Evidence">
            <Evidence ok={view.chainOk}>
              {view.chainOk ? "Evidence chain intact" : "Evidence chain broken"}
            </Evidence>
            <Evidence ok={view.presentedStateOk}>
              {view.presentedStateOk ? "Presented state reproducible" : "Presented state mismatch"}
            </Evidence>
            {timestampChip && <Evidence ok={timestampChip.ok}>{timestampChip.label}</Evidence>}
          </ul>
          {view.outcomeReason && (
            <p className={styles.verdictDetail}>Reason: {view.outcomeReason}</p>
          )}
        </Alert>

        {view.testMode && (
          <Alert tone="warning" size="sm" live="off" role="note">
            Test mode: not intended for execution.
          </Alert>
        )}

        <Card>
          <CardHeader title="Downloads" />
          <CardBody>
            <div className={styles.downloads}>
              {/* Not on the playground: the route behind it serves nothing there (it is the owner's download, signed in). */}
              {!playgroundOn() && (
                <a
                  className={buttonClass({ variant: "primary" })}
                  href={withBasePath(`/verify/${vtoken}/artifact`)}
                >
                  <Icon name="download" />
                  Signed document (PDF)
                </a>
              )}
              {view.hasCertificate && (
                <a className={buttonClass()} href={withBasePath(`/verify/${vtoken}/certificate`)}>
                  <Icon name="file-check-2" />
                  Certificate of completion (PDF)
                </a>
              )}
              <a className={buttonClass()} href={withBasePath(`/verify/${vtoken}/chain`)}>
                <Icon name="file-down" />
                Evidence chain (JSON)
              </a>
            </div>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Check this yourself" />
          <CardBody>
            <p className={styles.prose}>
              Nothing above has to be taken on trust. The{" "}
              <a href={withBasePath(`/verify/${vtoken}/chain`)}>evidence chain export (JSON)</a> carries every
              event&apos;s exact canonical bytes. Recompute each event hash as SHA-256(previous
              hash bytes + canonical bytes) with no access to this system. Each anchor&apos;s RFC
              3161 token timestamps SHA-256 over the raw bytes of its hex-decoded headHash.
            </p>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Artifact revisions" count={view.revisions.length} />
          {view.revisions.length === 0 ? (
            <CardBody>
              <p className={styles.prose}>The sealed artifact is still being committed.</p>
            </CardBody>
          ) : (
            <Table caption="Artifact revisions" density="compact" stack>
              <THead>
                <Tr>
                  <Th numeric>Revision</Th>
                  <Th>Kind</Th>
                  <Th>SHA-256</Th>
                  <Th>Created</Th>
                </Tr>
              </THead>
              <TBody>
                {view.revisions.map((r) => (
                  <Tr key={r.revision}>
                    <Td numeric>{r.revision}</Td>
                    <Td>{r.kind}</Td>
                    <Td>
                      <code className={styles.mono}>{r.sha256}</code>
                    </Td>
                    <Td>{utc(r.createdAt)}</Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          )}
        </Card>

        <Card>
          <CardHeader title="Seal identity" />
          <CardBody>
            {view.seal ? (
              <div className={styles.stack}>
                <Facts items={[{ label: "Sealed by", value: view.seal.commonName }]} />
                <CodeBlock
                  label="Certificate fingerprint (SHA-256)"
                  code={view.seal.fingerprintSha256}
                  wrap
                />
                <p className={styles.prose}>
                  Verify offline against this fingerprint: open the downloaded PDF&apos;s signature
                  panel and compare the signing certificate&apos;s SHA-256 fingerprint. This
                  instance publishes all of its fingerprints at{" "}
                  <a href={withBasePath("/.well-known/corsac-seal")}>/.well-known/corsac-seal</a>.
                </p>
              </div>
            ) : (
              <p className={styles.prose}>No seal certificate recorded yet.</p>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Trusted timestamp" />
          <CardBody>
            {view.timestampStatus === "failed" ? (
              <Alert tone="warning" size="sm" live="off" role="note">
                Sealed without trusted timestamp. Every configured timestamp authority failed. The
                seal is valid; the sealing time is server-asserted only.
              </Alert>
            ) : (
              <p className={styles.prose}>{TIMESTAMP_COPY[view.timestampStatus]}</p>
            )}
          </CardBody>
        </Card>

        {/* Corsac's instrument (canon §8): each event with its hash prefix
            in mono, tone on outcomes only. Oldest first, the order the chain
            is computed in. */}
        <Card>
          <CardHeader title="Event timeline" count={view.events.length} aside="Times in UTC" />
          <CardBody>
            <Timeline variant="audit" groupBy="day" timeZone="UTC">
              {view.events.map((e) => (
                <TimelineEvent
                  key={e.seq}
                  at={e.ts}
                  title={eventLabel(e.type)}
                  by={e.actorName || e.actorEmail ? personLabel(e.actorName, e.actorEmail) : undefined}
                  code={e.eventHash}
                  tone={OUTCOME[e.type] ?? "neutral"}
                >
                  {e.actorName && shownAddress(e.actorEmail) ? e.actorEmail : undefined}
                </TimelineEvent>
              ))}
            </Timeline>
          </CardBody>
        </Card>

        <footer className={pub.footer}>
          <p>
            This page is served to holders of the document&apos;s verification link. Each view and
            download is recorded in the document&apos;s access log.
          </p>
          {/* The one byline on this view (brand.md §1), at the quiet foot. */}
          <p>
            <CodefoxByline ground="light" className={pub.byline} />
          </p>
        </footer>
        <OrgFoot branding={branding} />
      </main>
    </PublicPage>
  );
}
