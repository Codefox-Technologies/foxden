"use client";
import { useEffect, useState } from "react";
import type { CulpeoLeadResponse, CulpeoMatch } from "@codefox/shared/contracts/culpeo-fennec.ts";
import { api, write } from "@/lib/client/api";
import type { FennecView } from "@/lib/fennec";
import { AppAction, AppNote, AppRecord } from "@/packages/brand/react/OtherApp";
import { toastError } from "@/packages/brand/react/Toaster";
import { madeInApp } from "@/packages/brand/react/made-in-app";

/** Fennec opens in one named window, so a second click reuses its tab (Cape's `FennecContact` does the same). */
const FENNEC_WINDOW = "fennec-contact";

/** Where they stand: "At Proposal", "Lead at New", with the company before it when the record is named by the person. */
function standing(m: CulpeoMatch, withCompany: boolean): string | null {
  const at = m.deal ? `At ${m.deal.stage}` : m.lead ? `Lead at ${m.lead.status}` : null;
  return [withCompany ? m.company : null, at].filter(Boolean).join(" · ") || null;
}

/** "21 Dec 2026", in the reader's own zone: the day is what a support agent needs, not the minute. */
const day = (at: string) => new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

type KnownMatch = Extract<FennecView, { state: "known" }>["matches"][number];

/**
 * One person as the suite has them: their record in Customers, then their last meeting, their last call and the
 * company's client space, each where Fennec has one and each opening in its own app.
 */
function Known({ match, named = false }: { match: KnownMatch; named?: boolean }) {
  const touches = [
    match.lastMeeting ? { app: "recall", words: "Last meeting", ...match.lastMeeting } : null,
    match.lastCall ? { app: "cape", words: "Last call", ...match.lastCall } : null,
  ].filter((touch) => touch !== null);
  return (
    <div className="suite-known">
      <AppRecord app="fennec" size="sm" place={false} name={named ? match.name : match.company || match.name} detail={standing(match, named)} href={match.url} target={FENNEC_WINDOW} />
      {touches.map((touch) => (
        <AppRecord key={touch.app} app={touch.app} size="sm" name={touch.words} detail={<time dateTime={touch.at}>{day(touch.at)}</time>} href={touch.url} data-last-touch={touch.app === "cape" ? "call" : "meeting"} />
      ))}
      {match.libraryUrl && <AppRecord app="library" size="sm" name="Client space" href={match.libraryUrl} />}
    </div>
  );
}

/**
 * Who the visitor is in Fennec (FNC-550), drawn from what this server asked: one person is a line linking their
 * record; several are how many, and a choice of them (never a guess); nobody is "Add as a lead". Nothing is drawn
 * while unpaired or with no email; a Fennec that did not answer, or an email whose sender could not be checked, is one quiet line.
 */
export function FennecPersonView({
  view,
  added,
  pending,
  add,
}: {
  view: FennecView | null;
  added: CulpeoLeadResponse | null;
  pending: boolean;
  add: () => void;
}) {
  if (!view || view.state === "off") return null;
  const unverified = view.state === "known" && view.unverified && view.matches.length > 0 && (
    <p className="detail-hint">Matched on an email the visitor gave, not verified</p>
  );
  return (
    <section data-fennec-person>
      <h3>Customers</h3>
      {view.state === "unreachable" ? (
        <AppNote app="fennec" state="silent" />
      ) : view.state === "unchecked" ? (
        <AppNote app="fennec" state="denied">This email could not be shown to come from its sender, so their card is not shown.</AppNote>
      ) : added ? (
        <AppRecord app="fennec" size="sm" place={false} name={added.created ? "The new lead" : "Already a lead"} href={added.url} target={FENNEC_WINDOW} />
      ) : view.matches.length === 1 ? (
        <Known match={view.matches[0]!} />
      ) : view.matches.length > 1 ? (
        <>
          <p className="detail-hint">{view.matches.length} people in Customers with this email. Pick one:</p>
          {view.matches.map((m) => (
            <Known key={m.contactId} match={m} named />
          ))}
        </>
      ) : (
        <AppAction app="fennec" size="sm" loading={pending} loadingLabel="Adding…" onClick={add}>
          Add as a lead
        </AppAction>
      )}
      {unverified}
    </section>
  );
}

/** The panel's Fennec section: asks this server when the panel opens, and adds the lead on a press. */
export function FennecPerson({ conversationId, userId, open }: { conversationId: string; userId: string; open: boolean }) {
  const [view, setView] = useState<FennecView | null>(null);
  const [added, setAdded] = useState<CulpeoLeadResponse | null>(null);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setView(null);
    setAdded(null);
    api<FennecView>(`/conversations/${conversationId}/fennec`)
      .then((v) => live && setView(v))
      // The panel never breaks over Fennec: a failed ask reads as Fennec not answering.
      .catch(() => live && setView({ state: "unreachable" }));
    return () => {
      live = false;
    };
  }, [conversationId, open]);
  const add = () => {
    setPending(true);
    write<CulpeoLeadResponse>(`/conversations/${conversationId}/fennec`, {}, "POST", { "X-Communications-User": userId })
      .then((lead) => {
        setAdded(lead);
        madeInApp({ app: "fennec", says: lead.created ? "Lead added" : "Already a lead", href: lead.url, target: FENNEC_WINDOW });
      }, (error) => toastError("Could not add the lead in Customers", error))
      .finally(() => setPending(false));
  };
  return <FennecPersonView view={view} added={added} pending={pending} add={add} />;
}
