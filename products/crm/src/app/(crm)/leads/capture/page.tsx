import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { db } from "@/db/client";
import { notFound } from "next/navigation";
import { features } from "@/config/env";
import { LINKEDIN_CAPTURE } from "@/modules/integrations/linkedin-capture";
import { requireUser } from "@/lib/session";
import { findContactByLinkedin } from "@/modules/contacts/repository";
import { getAccountUsage } from "@/modules/integrations/lusha/client";
import { canonicalLinkedin, isLinkedinProfileUrl } from "@/modules/integrations/lusha/linkedin-url";
import { decodeCapturePayload } from "@/modules/integrations/lusha/capture-util";
import { CaptureForm } from "./capture-form";
import { HeadBand } from "@brand/react/Frame";
import { PageHeader } from "@brand/react/feedback";

export const dynamic = "force-dynamic";
export const metadata = { title: "Capture from LinkedIn" };

/** Landing page for the extension's / bookmarklet's "Send to Fennec" — session-
 * authenticated, so the rep owns the captured lead. Not gated on Lusha: the lead
 * is created first and enrichment is a best-effort step on top, which an
 * instance without a key skips — as the extension endpoint and the MCP tool do. */
export default async function CapturePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireUser();
  if (!LINKEDIN_CAPTURE) notFound();
  const t = await getTranslations("leads.capture");
  const description = features.lusha() ? t("subtitleEnriched") : t("subtitle");
  const params = await searchParams;
  const one = (k: string) => (typeof params[k] === "string" ? (params[k] as string) : "");
  const payload = decodeCapturePayload(one("d"), one("url"), one("name"));

  if (!payload || !isLinkedinProfileUrl(payload.url)) {
    return (
      <Wrapper description={description}>
        <div className="max-w-2xl rounded-xl border border-border border-l-2 border-l-[var(--fx-danger)] bg-[var(--fx-surface)] px-4 py-3" role="alert">
          <p className="text-sm font-medium">No LinkedIn profile to capture</p>
          <p className="mt-1 text-sm text-muted-foreground">
            This page expects a LinkedIn profile URL. Use the “Send to Fennec” button on a
            linkedin.com/in/… profile.
          </p>
        </div>
      </Wrapper>
    );
  }

  const canonical = canonicalLinkedin(payload.url);
  const [existing, usage] = await Promise.all([
    findContactByLinkedin(db, canonical),
    getAccountUsage(),
  ]);

  return (
    <Wrapper description={description}>
      <CaptureForm
        payload={{ ...payload, url: canonical }}
        lushaEnabled={features.lusha()}
        creditsRemaining={usage?.remaining ?? null}
        existing={
          existing ? { id: existing.id, name: `${existing.firstName} ${existing.lastName}`.trim() } : null
        }
      />
    </Wrapper>
  );
}

/** The page in the list pages' shape: the title, one line under it, then the profile. */
function Wrapper({ description, children }: { description: string; children: ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-[1360px] space-y-5">
      <HeadBand composition="workspace">
        <PageHeader
          title="Capture from LinkedIn"
          description={description}
        />
      </HeadBand>
      {children}
    </div>
  );
}
