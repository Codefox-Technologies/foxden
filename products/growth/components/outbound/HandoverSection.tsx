import { Suspense } from "react";
import { Facts } from "@/packages/brand/react/Frame";
import { SettingsSection } from "@/components/settings/Section";
import { handOverSequencesAction } from "@/app/(app)/settings/fennec/actions";
import { HandoverForm } from "@/components/outbound/HandoverForm";
import { figure } from "@/lib/audience/words";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { readHandover } from "@/lib/outbound/handover";
import { HANDOVER_COPY } from "@/lib/outbound/words";

/** Fennec is asked behind the page, so a slow answer never holds Outreach. */
export function HandoverSection({ user }: { user: User }) {
  if (user.kind === "agent" || !canManage(user)) return null;
  return (
    <Suspense fallback={null}>
      <Offer user={user} />
    </Suspense>
  );
}

async function Offer({ user }: { user: User }) {
  const view = await readHandover(getDb(), user);
  if (!view.fennec.ok) return null;
  const { handedAt, sequences } = view.fennec.data;
  // Handed over with a draft made is done; handed over with none made is a hand-over to finish.
  if (handedAt ? view.made.length > 0 && !view.running : !sequences.length && !view.running) return null;
  const people = sequences.reduce((n, s) => n + s.enrolments.length, 0);
  return (
    <SettingsSection id="fennec-sequences" title={HANDOVER_COPY.title} description={HANDOVER_COPY.what}>
      {view.running ? (
        <p className="growth-muted">{HANDOVER_COPY.queued}</p>
      ) : (
        <div className="growth-stack">
          {sequences.length ? (
            <>
              <p>{HANDOVER_COPY.offer(sequences.length, people)}</p>
              <Facts items={sequences.map((s) => ({ label: s.name, value: `${s.steps.length === 1 ? "1 email" : `${s.steps.length} emails`}, ${s.enrolments.length === 1 ? "1 person" : `${figure(s.enrolments.length)} people`} in it` }))} />
            </>
          ) : null}
          <HandoverForm handOver={handOverSequencesAction} />
        </div>
      )}
    </SettingsSection>
  );
}
