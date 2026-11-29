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
import { withBasePath } from "@codefox/shared/http/base-path.ts";

export const metadata: Metadata = { title: "What Corsac Sign does not do" };

/**
 * The honest-limits page. Public by construction: `(dashboard)` is the only
 * route group and its layout is the auth gate, so a top-level directory needs
 * no middleware and no proxy change.
 *
 * Every claim here is quoted from where the product already states it — the
 * certificate footnotes, the TSA verifier's own comment, the verify page. If
 * one of those strings changes, this page is wrong and must change with it.
 */
export default function LimitationsPage() {
  return (
    <PublicPage label="What we do not do">
      <HeadBand composition="record" maxWidth={PUBLIC_READING}>
        <PageHeader
          title="What Corsac Sign does not do"
          description="Electronic signing is a field with a lot of implied certification in it. This page is the list of things Corsac Sign is not, written down before anyone has to ask."
        />
      </HeadBand>
      <main className={`${pub.main} ${pub.reading}`}>
        <Card>
          <CardBody>
            <Prose>
              <h2>It is not a qualified (or advanced) signature service</h2>
              <figure>
                <blockquote>
                  &ldquo;The seal on this document is cryptographic tamper evidence applied via
                  Corsac Sign. It is not an eIDAS advanced or qualified electronic signature or
                  seal.&rdquo;
                </blockquote>
                <figcaption>Printed on every certificate of completion we generate.</figcaption>
              </figure>
              <p>
                There is also no such thing as &ldquo;eIDAS certified software&rdquo; or &ldquo;21
                CFR Part 11 certified software&rdquo;. Under eIDAS, qualification attaches to a
                trust service provider admitted to an EU Trusted List, never to a product a
                customer installs. Part 11 describes how a regulated organization operates a system,
                including the parts of it no vendor touches; it is not a badge a vendor can hold on
                your behalf. A supplier claiming either is describing a certificate that does not
                exist.
              </p>
            </Prose>
          </CardBody>
        </Card>

        <Card>
          <CardBody>
            <Prose>
              <h2>What a signature validator will say, and what it means</h2>
              <p>
                Put a Corsac-sealed PDF through the EU DSS validator and the report reads{" "}
                <code>INDETERMINATE / NO_CERTIFICATE_CHAIN_FOUND</code>. That is the correct and
                expected verdict for a well-formed advanced signature whose signer is not on an EU
                Trusted List. It says: the signature is structurally sound and the digest checks
                out, but I cannot place this certificate under a qualified trust anchor.
              </p>
              <p>
                It does not say the signature is invalid, and it does not say the file was altered:
                an altered file fails on the digest, which is a different finding entirely. Read
                INDETERMINATE as &ldquo;not qualified&rdquo;, not as &ldquo;not valid&rdquo;.
              </p>
            </Prose>
          </CardBody>
        </Card>

        <Card>
          <CardBody>
            <Prose>
              <h2>The seal is self-signed unless you bring your own certificate</h2>
              <p>
                An instance generates its own sealing key and certificate on first boot, and
                publishes every fingerprint it has ever sealed with at{" "}
                <a href={withBasePath("/.well-known/corsac-seal")}>/.well-known/corsac-seal</a>. Nothing external
                vouches for that certificate: it is a tamper-evidence anchor, not an identity
                assertion.
              </p>
              <p>
                An operator can import a PKCS #12 bundle from a certificate authority instead, and
                from that point the seal chains to whatever that authority is worth. Corsac does not
                supply the certificate and does not pretend to be the authority.
              </p>
            </Prose>
          </CardBody>
        </Card>

        <Card>
          <CardBody>
            <Prose>
              <h2>The timestamp is verified; the timestamp authority is not pinned</h2>
              <p>
                Every RFC 3161 token is checked in full before it is trusted: token signature,
                message imprint against the bytes we asked to have stamped, the{" "}
                <code>id-kp-timeStamping</code> extended key usage, ESSCertID, and the stamped time
                falling inside the signer certificate&apos;s validity window.
              </p>
              <figure>
                <blockquote>
                  &ldquo;this does NOT chain the cert to a pinned TSA trust anchor, so it does not
                  by itself stop a token signed by an attacker-minted cert on a MITM&apos;d http
                  TSA.&rdquo;
                </blockquote>
                <figcaption>
                  The comment above that check, in the code that performs it.
                </figcaption>
              </figure>
            </Prose>
          </CardBody>
        </Card>

        <Card>
          <CardBody>
            <Prose>
              <h2>An anchor proves a prefix, not an absence</h2>
              <figure>
                <blockquote>
                  &ldquo;This anchor proves the events up to seq N existed as recorded when this
                  certificate was generated; later events must extend it (prefix inclusion). It does
                  not by itself prove absence of later events; terminal anchors and counterparty
                  copies do.&rdquo;
                </blockquote>
                <figcaption>Printed beside the head hash on every certificate.</figcaption>
              </figure>
            </Prose>
          </CardBody>
        </Card>

        <Card>
          <CardBody>
            <Prose>
              <h2>If every timestamp authority is unreachable, the time is ours alone</h2>
              <figure>
                <blockquote>
                  &ldquo;Sealed without trusted timestamp. Every configured timestamp authority
                  failed. The seal is valid; the sealing time is server-asserted only.&rdquo;
                </blockquote>
                <figcaption>Shown on the public verification page when that happens.</figcaption>
              </figure>
            </Prose>
          </CardBody>
        </Card>

        <Card>
          <CardBody>
            <Prose>
              <h2>The evidence export carries each signer&apos;s IP address and browser</h2>
              <p>
                Deliberately, and without an API key in front of it. Those bytes are inside the hash
                the evidence chain covers: stripping them would change the hash of every document
                already sealed, and gating them behind a credential would break the one promise the
                export exists to keep: that it re-verifies with no access to our systems.
              </p>
              <p>
                The exposure is bounded by the verification link, which only ever travels with the
                executed document. Every export is rate-limited and written to that document&apos;s
                access log.
              </p>
            </Prose>
          </CardBody>
        </Card>

        <Card>
          <CardBody>
            <Prose>
              <h2>
                What we can tell you about a PDF you upload: four answers, none of them
                &ldquo;valid&rdquo;
              </h2>
              <p>
                Hand us bytes and we will say what this instance can attest about them, and nothing
                more. There is no plain &ldquo;valid&rdquo; verdict, because a bare yes would be a
                claim we cannot support.
              </p>
              <table>
                <thead>
                  <tr>
                    <th>Verdict</th>
                    <th>What it means</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>
                      <code>revision_match</code>
                    </td>
                    <td>
                      Byte-for-byte a revision we recorded. Reported with the document&apos;s
                      terminal status and whether a later revision supersedes it.
                    </td>
                  </tr>
                  <tr>
                    <td>
                      <code>valid_augmented</code>
                    </td>
                    <td>
                      Our seal verifies over the signed prefix and the tail carries only benign
                      additions of our own: a document timestamp or a validation-data store.
                    </td>
                  </tr>
                  <tr>
                    <td>
                      <code>sealed_then_modified</code>
                    </td>
                    <td>
                      Our seal verifies over the prefix, but the tail carries content. This is what
                      a shadow attack looks like.
                    </td>
                  </tr>
                  <tr>
                    <td>
                      <code>unknown</code>
                    </td>
                    <td>
                      No revision match and no signer we know. Not a claim that the file is forged,
                      only that we can say nothing about it.
                    </td>
                  </tr>
                </tbody>
              </table>
              <Alert tone="info" size="sm" live="off" role="note">
                When a valid seal of ours covers bytes we never recorded, the document&apos;s
                identity is reported as unrecorded rather than guessed. This check runs today at{" "}
                <code>POST /api/verify</code>; it has no page of its own yet, so reaching it needs
                an HTTP client.
              </Alert>
            </Prose>
          </CardBody>
        </Card>

        <footer className={pub.footer}>
          <p>
            Who processes what, and what changes when you host Corsac yourself:{" "}
            <a href={withBasePath("/trust")}>trust and subprocessors</a>.
          </p>
          {/* The one byline on this view (brand.md §1), at the quiet foot. */}
          <p>
            <CodefoxByline ground="light" className={pub.byline} />
          </p>
        </footer>
      </main>
    </PublicPage>
  );
}
