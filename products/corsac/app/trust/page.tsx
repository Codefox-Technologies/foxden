import type { Metadata } from "next";
import pub from "@/app/public-pages.module.css";
import { PUBLIC_READING, PublicPage } from "@/components/brand/BrandScreen";
import { CodefoxByline } from "@/packages/brand/react/Lockup";
import { CardBody } from "@/packages/brand/react/Card";
import { Card } from "@/packages/brand/react/controls";
import { PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand } from "@/packages/brand/react/Frame";
import { Alert } from "@/packages/brand/react/Notice";
import { Prose } from "@/packages/brand/react/Reading";
import { count, eq } from "drizzle-orm";
import { aiReady } from "@/lib/ai/client";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { webhooks } from "@/lib/db/schema";
import { getInstanceSettings } from "@/lib/settings";
import { type InstanceFacts, subprocessors } from "@/lib/trust";
import { withBasePath } from "@codefox/shared/http/base-path.ts";
import { orgName } from "@/lib/config/org";

export const metadata: Metadata = { title: "Trust and subprocessors" };

/** Never prerendered: the table is this instance's configuration. */
export const dynamic = "force-dynamic";

/** Every login page links here, so a failed read costs a row's detail, never the page. */
async function instanceFacts(): Promise<InstanceFacts> {
  const ready = aiReady("fast");
  try {
    const [{ tsaUrls }, [{ n }]] = await Promise.all([
      getInstanceSettings(db),
      db.select({ n: count() }).from(webhooks).where(eq(webhooks.enabled, true)),
    ]);
    return { tsaUrls, webhookCount: n, aiReady: await ready };
  } catch (e) {
    console.warn(`[trust] could not read instance settings: ${e instanceof Error ? e.name : "unknown"}`);
    return { tsaUrls: null, webhookCount: 0, aiReady: await ready };
  }
}

/**
 * Public. The subprocessor table is built from this instance's own configuration (`lib/trust.ts`), so a
 * self-hosted box lists its own parties.
 */
export default async function TrustPage() {
  const e = env();
  const rows = subprocessors(e, await instanceFacts());
  return (
    <PublicPage label="Trust">
      <HeadBand composition="record" maxWidth={PUBLIC_READING}>
        <PageHeader
          title="Trust and subprocessors"
          description={`Who touches the data on ${orgName()}'s instance, when, and what changes the moment you run Corsac Sign yourself.`}
        />
      </HeadBand>
      <main className={`${pub.main} ${pub.reading}`}>
        <Card>
          <CardBody>
            <Prose>
              <h2>Where the data lives</h2>
              <p>
                Postgres and the uploaded, stamped and sealed files are self-hosted in a volume
                beside the application. Neither is a managed third-party service, and no document
                content leaves the instance in the ordinary course of signing. Off-box backups, where
                the operator runs them, are encrypted before they leave.
              </p>
              <p>The sealing key is generated on the instance and never leaves it.</p>
            </Prose>
          </CardBody>
        </Card>

        <Card>
          <CardBody>
            <Prose>
              <h2>Subprocessors</h2>
              {rows.length === 0 ? (
                <p>This instance sends data to no outside party.</p>
              ) : (
                <table>
                  <thead>
                    <tr>
                      <th>Party</th>
                      <th>Purpose</th>
                      <th>Data</th>
                      <th>When</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.party}>
                        <td>{r.party}</td>
                        <td>{r.purpose}</td>
                        <td>{r.data}</td>
                        <td>{r.when}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {e.EMAIL_BACKEND === "none" && <p>This instance sends no email.</p>}
            </Prose>
          </CardBody>
        </Card>

        <Card>
          <CardBody>
            <Prose>
              <h2>Self-hosting inverts this table</h2>
              <p>
                The list above is built from this instance&apos;s own configuration. Run Corsac Sign on
                your own infrastructure and the relationship turns over completely: you are the
                controller, the subprocessors are the ones you choose, and Codefox is not among them
                unless you choose it.
              </p>
              <Alert tone="info" size="sm" live="off" role="note">
                With no access to your database, your files or your sealing key, Codefox may not be
                a processor of your data at all. A data processing agreement naming us in that role
                would be describing a relationship that does not exist, which is worth saying out
                loud before anyone signs one.
              </Alert>
            </Prose>
          </CardBody>
        </Card>

        <Card>
          <CardBody>
            <Prose>
              <h2>What the seal is not</h2>
              <p>
                The seal shows that a document has not changed since it was signed. It is not an eIDAS advanced or
                qualified electronic signature or seal, so a signature validator that looks for an EU Trusted List
                reports INDETERMINATE: read that as &ldquo;not qualified&rdquo;, not as &ldquo;not valid&rdquo;.
              </p>
              <p>
                Unless the operator imported a certificate from an authority, the sealing certificate is this
                instance&apos;s own, and every one it has sealed with is listed at{" "}
                <a href={withBasePath("/.well-known/corsac-seal")}>/.well-known/corsac-seal</a>. When no timestamp
                authority answers, a document is still sealed, and its time is then the server&apos;s own. A timestamp is
                checked in full, but its authority is not compared with a list of trusted ones.
              </p>
              <p>
                A document&apos;s evidence export carries each signer&apos;s IP address and browser, because the hashes it
                proves were taken over them. Only someone with the document&apos;s verify link can download it.
              </p>
            </Prose>
          </CardBody>
        </Card>

        <footer className={pub.footer}>
          <p>
            <CodefoxByline ground="light" className={pub.byline} />
          </p>
        </footer>
      </main>
    </PublicPage>
  );
}
