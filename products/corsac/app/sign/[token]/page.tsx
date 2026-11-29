import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import CeremonyView, { type ActiveCeremony } from "@/components/ceremony/CeremonyView";
import TerminalScreen from "@/components/ceremony/TerminalScreen";
import { mailIsOff } from "@/lib/config/env";
import WaitingScreen from "@/components/ceremony/WaitingScreen";
import { signedInEmail } from "@/lib/ceremony/account";
import { loadCeremony } from "@/lib/ceremony/actions";
import { NotFoundError } from "@/lib/ceremony/errors";
import { CEREMONY_COOKIE } from "@/lib/ceremony/http";
import type { CeremonyState } from "@/lib/ceremony/state";
import { getBranding } from "@/lib/branding";
import { db } from "@/lib/db/client";
import { embedAllowedOrigins } from "@/lib/embed/allowlist";
import { isAllowedOrigin, normalizeOrigin } from "@/lib/embed/origins";

export const metadata: Metadata = { title: "Sign document" };

// The ceremony is stateful per request — never prerender or cache.
export const dynamic = "force-dynamic";

/**
 * Server component: resolves the token by calling loadCeremony directly —
 * no HTTP hop, same side-effect semantics as GET /api/sign/[token] (the
 * first GET records link_opened; that side effect takes no request meta —
 * the link_opened actor is the recipient, per lib/ceremony/actions.ts).
 * Subsequent mutations from the client go through the HTTP endpoints.
 */
export default async function SignPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ embed?: string; return_origin?: string }>;
}) {
  const { token } = await params;
  // Embedded only when the link says so AND its origin is on the allowlist
  // right now: a hand-edited return_origin earns no chrome change and, above
  // all, no postMessage target.
  const q = await searchParams;
  const candidate = q.embed === "1" ? normalizeOrigin(q.return_origin ?? "") : null;
  const embedOrigin =
    candidate && isAllowedOrigin(candidate, await embedAllowedOrigins()) ? candidate : null;
  const otpSession = (await cookies()).get(CEREMONY_COOKIE)?.value;
  let state: CeremonyState;
  try {
    state = await loadCeremony(db, token, otpSession, await signedInEmail());
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }

  const branding = await getBranding(db);

  if (state.kind === "waiting") {
    return <WaitingScreen testMode={state.testMode} branding={branding} mailOff={mailIsOff()} />;
  }
  if (state.kind !== "active") {
    return (
      <TerminalScreen
        kind={state.kind}
        role={state.kind === "already_signed" ? state.role : undefined}
        testMode={state.testMode}
        branding={branding}
        mailOff={mailIsOff()}
      />
    );
  }

  const active: ActiveCeremony = {
    token,
    docTitle: state.doc.title,
    testMode: state.testMode,
    recipient: {
      id: state.recipient.id,
      name: state.recipient.name,
      email: state.recipient.email,
      role: state.recipient.role,
    },
    fields: state.fields,
    otpRequired: state.otpRequired,
    otpVerified: state.otpVerified,
    accessCodeRequired: state.accessCodeRequired,
    accessCodeVerified: state.accessCodeVerified,
    mailboxProven: state.mailboxProven,
    saved: state.saved,
    handoffAvailable: state.handoffAvailable,
    canDelegate: state.canDelegate,
    consented: state.consented,
    consentTextVersion: state.doc.consentTextVersion,
    finishTextVersion: state.doc.finishTextVersion,
    branding,
    mailOff: mailIsOff(),
  };
  return <CeremonyView state={active} embedOrigin={embedOrigin} documentId={state.doc.id} />;
}
