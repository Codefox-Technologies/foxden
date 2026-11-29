"use client";
import { useEffect, useState } from "react";
import type { CulpeoLeadResponse, CulpeoMatch } from "@codefox/shared/contracts/culpeo-fennec.ts";
import { api, write } from "@/lib/client/api";
import type { FennecView } from "@/lib/fennec";
import { ProductMark } from "@/packages/brand/react/Lockup";
import { toastError } from "@/packages/brand/react/Toaster";

/** Fennec opens in one named window, so a second click reuses its tab (Cape's `FennecContact` does the same). */
export const FENNEC_WINDOW = "fennec-contact";

/** "Acme, at Proposal": the company (else the name), then where they stand. */
export function fennecLine(m: CulpeoMatch): string {
  const who = m.company || m.name;
  return m.deal ? `${who}, at ${m.deal.stage}` : m.lead ? `${who}, a lead at ${m.lead.status}` : who;
}

/** "Open in Vulpes" beside a record's link: the company's client space in Library, drawn only when there is one. */
function VulpesLink({ url }: { url: string | null }) {
  return url ? (
    <>
      {" "}
      <a className="detail-link" href={url} target="_blank" rel="noopener noreferrer">
        Open in Vulpes
      </a>
    </>
  ) : null;
}

/**
 * Who the visitor is in Fennec (FNC-550), drawn from what this server asked: one person is a line linking their
 * record; several are how many, and a choice of them (never a guess); nobody is "Add as a lead". Nothing is drawn
 * while unpaired or with no email; a Fennec that did not answer is one quiet line.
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
      <h3>
        <ProductMark app="fennec" size={16} className="brand-mark" />
        Fennec
      </h3>
      {view.state === "unreachable" ? (
        <p className="detail-hint">Fennec did not answer.</p>
      ) : added ? (
        <a className="detail-link" href={added.url} target={FENNEC_WINDOW} rel="noopener noreferrer">
          {added.created ? "Added. Open the lead" : "Already a lead. Open it"}
        </a>
      ) : view.matches.length === 1 ? (
        <p>
          In Fennec:{" "}
          <a className="detail-link" href={view.matches[0]!.url} target={FENNEC_WINDOW} rel="noopener noreferrer">
            {fennecLine(view.matches[0]!)}
          </a>
          <VulpesLink url={view.matches[0]!.libraryUrl} />
        </p>
      ) : view.matches.length > 1 ? (
        <>
          <p className="detail-hint">{view.matches.length} people in Fennec with this email. Pick one:</p>
          {view.matches.map((m) => (
            <p key={m.contactId}>
              <a className="detail-link" href={m.url} target={FENNEC_WINDOW} rel="noopener noreferrer">
                {m.name}: {fennecLine(m)}
              </a>
              <VulpesLink url={m.libraryUrl} />
            </p>
          ))}
        </>
      ) : (
        <button type="button" className="fx-btn fx-btn-sm" disabled={pending} onClick={add}>
          <ProductMark app="fennec" size={14} className="brand-mark" />
          {pending ? "Adding…" : "Add as a lead"}
        </button>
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
      .then(setAdded, (error) => toastError("Could not add the lead in Fennec", error))
      .finally(() => setPending(false));
  };
  return <FennecPersonView view={view} added={added} pending={pending} add={add} />;
}
