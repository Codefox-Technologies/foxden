/**
 * Call notes' own card on Settings, Brain (B2): whether Arctic and Fennec are paired with this box,
 * whether Arctic has heard which calls the admin asked for, the calls waiting (each reason saying what it waits for,
 * what would place it and when its calls are forgotten), and loading past calls (H3), offered on a pairing that never
 * loaded any. What it shows at once is the state; every sentence it said before is under More, word for word.
 */
import { formatDate } from "@codefox/shared/format";
import { eq } from "drizzle-orm";
import { CardBody, CardSep, SubHead } from "@/packages/brand/react/Card";
import { Chip } from "@/packages/brand/react/controls";
import { Facts } from "@/packages/brand/react/Frame";
import { Accordion } from "@/packages/brand/react/Navigation";
import { Alert } from "@/packages/brand/react/Notice";
import { LOAD_PAGE, LOAD_REASON_WORDS, latestLoad, withoutSpaceWords } from "@/lib/brain/listen/load";
import type { WaitingReason } from "@/lib/brain/listen/waiting";
import { listenOptions, orgSwitch, type BrainWords } from "@/lib/brain/settings";
import { arcticPeer, arcticSecret, env, fennecPeer } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { brainOrgSettings } from "@/lib/db/schema";
import { PastCallsForms } from "../BrainForms";
import type { CardParts } from "./types";

const day = (d: Date) => formatDate(d, { timeZone: "UTC" });
const callCount = (n: number) => `${n} ${n === 1 ? "call" : "calls"}`;

/** Where on this page a waiting call's fix is made, by the setting it names. */
const FIX_HREF: Record<string, string> = { unmatchedSpaceId: "#brain-listen", makeSpaces: "#brain-listen", on: "#brain-listen", identity_id: "#brain-identity" };

export async function ListenCard({ organisationId, words, reasons }: { organisationId: string; words: BrainWords; reasons: WaitingReason[] }): Promise<CardParts> {
  const e = env();
  const db = getDb();
  const arctic = !!arcticSecret(e);
  const fennec = !!fennecPeer(e);
  const listen = listenOptions((await orgSwitch(db, organisationId, "listen")).options);
  const calls = listen.calls;
  const [heard] = await db.select({ calls: brainOrgSettings.arcticCalls }).from(brainOrgSettings).where(eq(brainOrgSettings.organisationId, organisationId));
  const load = arctic ? await latestLoad(db, organisationId) : null;
  const reachable = !!arcticPeer(e);
  // What the count found of calls whose company has no space here, with "a space for a company with none" off and on (H3b).
  const without = load?.status === "counted" && load.withoutSpace ? withoutSpaceWords(load.withoutSpace, load.total, words, listen) : null;

  const pairing = (
    <>
      {arctic ? (calls === "matched" ? "Arctic is paired: calls shared with the whole organisation arrive here, and every call with someone on it Fennec files under a company." : "Arctic is paired: calls its people share with the whole organisation arrive here.") : "Arctic is not paired with Vulpes yet, so no calls arrive. Whoever looks after the server pairs the two."}{" "}
      {fennec ? `Fennec says which company and deal each call belongs to, and the call goes to that company's ${words.space}.` : `Fennec is not paired, so a call cannot be placed in a ${words.space}.`} The transcript always stays in Arctic.
    </>
  );

  const extra = (
    <>
      <CardSep />
      <CardBody>
        <div className="lib-row">
          <Chip tone={arctic ? "success" : "warning"}>{arctic ? "Arctic paired" : "Arctic not paired"}</Chip>
          <Chip tone={fennec ? "success" : "warning"}>{fennec ? "Fennec paired" : "Fennec not paired"}</Chip>
        </div>
        {arctic && calls === "shared" && heard?.calls === "matched" && (
          <Alert tone="info" size="sm" title="Arctic has not heard this choice yet">
            Arctic last confirmed it sends every call matched to a company, so until it hears that only shared calls arrive now, it may still send calls not shared with the organisation. Vulpes refuses each one and forgets any copy it holds; Arctic is told again every hour until it confirms.
          </Alert>
        )}
        {arctic && calls === "matched" && heard?.calls !== "matched" && (
          <Alert tone="info" size="sm" title="Arctic has not confirmed this choice yet">
            {reachable ? "Arctic has not confirmed this choice yet, so it still sends only calls shared with the organisation. It is told again every hour until it confirms, and with every count of past calls." : "This Vulpes cannot reach Arctic to tell it this choice: it does not know Arctic's address yet, which whoever looks after the server sets. Until then Arctic sends only calls shared with the organisation."}
          </Alert>
        )}
      </CardBody>
      {reasons.length > 0 && (
        <section id="brain-calls-waiting" aria-labelledby="brain-calls-waiting-title">
          <CardSep />
          <CardBody>
            <SubHead id="brain-calls-waiting-title">{`${callCount(reasons.reduce((t, r) => t + r.count, 0))} waiting`}</SubHead>
            <p className="fx-hint">Each waits for something. Open one to see what would file it.</p>
          </CardBody>
          <Accordion
            flush
            type="multiple"
            items={reasons.map((r) => ({
              value: r.reason,
              title: `${callCount(r.count)}: ${r.waitsFor}`,
              meta: r.forgetUntil ? `Forgotten by ${day(r.forgetUntil)}` : undefined,
              content: (
                <div className="lib-stack">
                  <p>{`What would place ${r.count === 1 ? "it" : "them"}: ${r.wouldPlace}`}</p>
                  {r.fix.spaces.length > 0 && <p className="fx-hint">{`Spaces: ${r.fix.spaces.map((sp) => sp.name ?? "one you cannot open").join(", ")}.`}</p>}
                  {r.forgetFrom && r.forgetUntil && (
                    <p className="fx-hint">{day(r.forgetFrom) === day(r.forgetUntil) ? `Forgotten on ${day(r.forgetFrom)} if nothing places ${r.count === 1 ? "it" : "them"}.` : `Forgotten from ${day(r.forgetFrom)} to ${day(r.forgetUntil)} if nothing places them.`}</p>
                  )}
                  {r.fix.setting && FIX_HREF[r.fix.setting] && (
                    <p>
                      <a className="fx-link" href={FIX_HREF[r.fix.setting]}>{r.fix.setting === "identity_id" ? "Choose an agent" : "Go to the setting"}</a>
                    </p>
                  )}
                </div>
              ),
            }))}
          />
        </section>
      )}
      {arctic && (
        <section aria-labelledby="brain-past-calls">
          <CardSep />
          <CardBody>
            <SubHead id="brain-past-calls">Past calls</SubHead>
            {!load && <p className="fx-hint">Calls Arctic held before it was paired are not here. Count them to see how many Arctic would send; nothing is sent until you press Load.</p>}
            {load?.status === "counted" && <p>{`Arctic would send ${callCount(load.total)}${load.since ? ` from ${day(new Date(`${load.since}T00:00:00Z`))}` : ""}. Nothing has been sent.`}</p>}
            {without && <p className="fx-hint">{"unknown" in without ? without.unknown : without.head}</p>}
            {load?.status === "running" && <p>{`Loading: ${load.sent} of about ${load.total} sent, ${LOAD_PAGE} at a time. Each is filed as a live call is, and one already here is not filed again.`}</p>}
            {load?.status === "done" && <p className="fx-hint">{`Loaded ${callCount(load.sent)}${load.finishedAt ? ` on ${day(load.finishedAt)}` : ""}.`}</p>}
            {(load?.status === "stopped" || load?.status === "failed") && <p className="fx-hint">{`${load.status === "failed" ? "The last load failed" : "The last load stopped"} after ${callCount(load.sent)}. ${load.reason ? (LOAD_REASON_WORDS[load.reason] ?? "") : ""}`}</p>}
            <PastCallsForms load={load ? { id: load.id, status: load.status, total: load.total } : null} />
          </CardBody>
        </section>
      )}
    </>
  );

  const details = (
    <Facts
      items={[
        { label: "Arctic and Fennec", value: pairing },
        ...(without && !("unknown" in without) ? [{ label: "The past calls counted", value: <>{without.off} {without.on}</> }] : []),
      ]}
    />
  );
  const waiting = reasons.reduce((t, r) => t + r.count, 0);
  return { extra, extraTitle: waiting ? `${callCount(waiting)} waiting, and past calls` : "Pairing and past calls", details };
}
