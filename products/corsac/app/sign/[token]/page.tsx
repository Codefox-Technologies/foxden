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

// Stateful per request: never prerender or cache.
export const dynamic = "force-dynamic";

/**
 * Calls loadCeremony directly, with the same side effect as GET /api/sign/[token]: the first load records
 * link_opened, whose actor is the recipient.
 */
export default async function SignPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ embed?: string; return_origin?: string }>;
}) {
  const { token } = await params;
  // Embedded only when the link says so and its origin is on the allowlist right now: a hand-edited
  // return_origin earns no chrome change and no postMessage target.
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
