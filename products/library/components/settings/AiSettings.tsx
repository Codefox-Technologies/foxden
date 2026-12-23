/**
 * The choices that decide who can read what AI writes are asked for with those words before they are
 * switched on. How a part works in detail is changed over MCP (`set_brain`).
 */
import type { ReactNode } from "react";
import { and, eq, isNull } from "drizzle-orm";
import { formatDate } from "@codefox/shared/format";
import { AI_NOT_READY, aiReady, aiStatus } from "@/lib/ai/status";
import { IDENTITY_WORDS, namedIdentity } from "@/lib/brain/identity";
import { callCounts, waitingReasons } from "@/lib/brain/listen/waiting";
import { momentOptions } from "@/lib/brain/moments/registry";
import { momentViews } from "@/lib/brain/moments/status";
import { brainWords, listenOptions, orgSwitches, pageOptions, partTitle, type BrainCapability } from "@/lib/brain/settings";
import { adminConnected, env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { HYBRID_SENDS_SCREEN, hybridStatus } from "@/lib/search/hybrid-settings";
import { listSpaces, type Viewer } from "@/lib/spaces/access";
import { companyType } from "@/lib/spaces/types";
import { askOn } from "@/lib/suite/settings";
import { setAgentAction, setAskOnAction, setHybridOnAction, setMomentAction, setPartAction, setPartChoiceAction, setUnmatchedSpaceAction } from "@/app/(app)/settings/ai/actions";
import { makeSpacesLines, MATCHED_LINES, MOMENT_LINES, PART_LINES, STAGE_WHO } from "@/components/brain/brain-words";
import { Alert } from "@/packages/brand/react/Notice";
import { Field, Select } from "@/packages/brand/react/controls";
import { ChooseForm } from "./ChooseForm";
import { SettingsCard } from "./SettingsCard";
import { SettingSwitch } from "./SettingSwitch";

const PARTS = ["listen", "brief", "page", "followup"] as const satisfies readonly BrainCapability[];

const calls = (n: number) => `${n} ${n === 1 ? "call" : "calls"}`;

export async function AiSettings({ viewer }: { viewer: Viewer }) {
  const db = getDb();
  const org = viewer.organisationId;
  const words = await brainWords(db, org);
  const [switches, named, ask, hybrid, reasons, counts, moments, linked, agents] = await Promise.all([
    orgSwitches(db, org),
    namedIdentity(db, org),
    askOn(db, org),
    hybridStatus(db, org),
    waitingReasons(db, viewer, words),
    callCounts(db, org),
    momentViews(db, org, words),
    companyType(db, org),
    db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(and(eq(users.organisationId, org), eq(users.kind, "agent"), isNull(users.deactivatedAt))).orderBy(users.name),
  ]);
  const ai = aiStatus();
  // Connected is not served: a fresh Admin holds no AI key and answers every call with a refusal.
  const notReady = ai.offWords ?? ((await aiReady("best")) ? null : AI_NOT_READY);
  const listen = listenOptions(switches.listen.options);
  const page = pageOptions(switches.page.options);
  const make = makeSpacesLines(linked?.defaultVisibility ?? null, words);
  const matched = MATCHED_LINES(words);
  const moment = momentOptions(switches.moments.options);
  const anything = PARTS.some((p) => switches[p].on) || moments.some((m) => m.on);
  const noAgent = anything && (named ? (named.active ? null : IDENTITY_WORDS.suspended) : adminConnected(env()) ? IDENTITY_WORDS.none : null);
  const spaces = (await listSpaces(db, viewer)).filter((s) => s.kind === "shared");
  const waiting = reasons.reduce((n, r) => n + r.count, 0);
  const widens: Partial<Record<BrainCapability, string[]>> = {
    listen: [listen.calls === "matched" ? matched.who : "", listen.makeSpaces ? make.who : ""].filter(Boolean),
    page: page.showStage ? [STAGE_WHO(words)] : [],
  };

  return (
    <>
      {notReady && <Alert tone="info" title="AI is not on yet">{notReady} What you choose here is kept for then.</Alert>}
      {noAgent && <Alert tone="danger" title="Nothing below runs yet">{noAgent}</Alert>}

      <SettingsCard id="ai-find" title="Finding things" subtitle="What people get when they search or ask." flush>
        <Rows label="Finding things">
          <SettingSwitch action={setAskOnAction} failed="Could not change whether people can ask." on={ask} label="Ask a question" description="An answer written from the pages the person can open, each sentence linked to where it came from." />
          <SettingSwitch
            action={setHybridOnAction}
            failed="Could not change search by meaning."
            on={hybrid.on}
            label="Search by meaning"
            description={hybrid.on && hybrid.state !== "on" ? hybrid.words : "Finds a page that says the same thing in other words."}
            ask={{ title: "Search by meaning as well as by words?", message: HYBRID_SENDS_SCREEN, confirmLabel: "Switch on" }}
          />
        </Rows>
      </SettingsCard>

      <SettingsCard id="ai-work" title="Work it does on its own" subtitle="As an agent. What it writes is marked as AI, and a page's history undoes it." flush>
        <Rows label="Work it does on its own">
          {PARTS.map((p) => {
            const lines = PART_LINES[p](words);
            const title = partTitle(p, words);
            return (
              <SettingSwitch
                key={p}
                action={setPartAction.bind(null, p)}
                failed={`Could not change ${title.toLowerCase()}.`}
                on={switches[p].on}
                label={title}
                description={`${lines.does} ${lines.who}`}
                ask={widens[p]?.length ? { title: `Switch on ${title.toLowerCase()}?`, message: widens[p].join(" "), confirmLabel: "Switch on" } : undefined}
              />
            );
          })}
          {moments.map((m) => {
            const lines = MOMENT_LINES[m.id](words);
            const on = switches.moments.on && moment[m.id];
            return (
              <SettingSwitch
                key={m.id}
                action={setMomentAction.bind(null, m.id)}
                failed={`Could not change ${m.name.toLowerCase()}.`}
                on={on}
                label={m.name}
                description={on && m.waitingWords ? m.waitingWords : `${lines.does} ${lines.who}`}
                ask={{ title: `${m.name}: switch on?`, message: lines.who, confirmLabel: "Switch on" }}
              />
            );
          })}
        </Rows>
      </SettingsCard>

      <SettingsCard id="ai-reach" title="Who can read what it writes" subtitle="Each of these lets more people read something, so each is yours to decide." flush>
        <Rows label="Who can read what it writes">
          <SettingSwitch
            action={setPartChoiceAction.bind(null, "matched")}
            failed="Could not change which calls arrive."
            on={listen.calls === "matched"}
            label={matched.label}
            description={`${matched.does} ${matched.who}`}
            ask={{ title: `${matched.label}?`, message: matched.who, confirmLabel: "Switch on" }}
            askOff={counts.notShared > 0 ? { title: `Forget ${calls(counts.notShared)} not shared with everyone?`, message: "Their notes are removed from Vulpes. Lines a person added stay.", confirmLabel: "Forget them", tone: "danger" } : undefined}
          />
          <SettingSwitch
            action={setPartChoiceAction.bind(null, "makeSpaces")}
            failed="Could not change whether it makes spaces."
            on={listen.makeSpaces}
            label={`A ${words.space} for a company with none`}
            description={`${make.does} ${make.who}`}
            ask={{ title: `Make a ${words.space} for a company with none?`, message: make.who, confirmLabel: "Switch on" }}
          />
          <SettingSwitch
            action={setPartChoiceAction.bind(null, "showStage")}
            failed="Could not change whether the deal's stage shows."
            on={page.showStage}
            label="The deal's stage on overview pages"
            description={STAGE_WHO(words)}
            ask={{ title: "Show the deal's stage on overview pages?", message: STAGE_WHO(words), confirmLabel: "Switch on" }}
          />
          <ChooseForm action={setUnmatchedSpaceAction} failed="Could not save where those calls go.">
            <Field label="Calls with no company go to" hint="Everyone who can open that space can read their notes. With none chosen, such a call waits, then is forgotten.">
              <Select name="spaceId" defaultValue={listen.unmatchedSpaceId ?? ""}>
                <option value="">Nowhere</option>
                {listen.unmatchedSpaceId && !spaces.some((s) => s.id === listen.unmatchedSpaceId) && <option value={listen.unmatchedSpaceId}>A space you cannot open</option>}
                {spaces.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </Select>
            </Field>
          </ChooseForm>
        </Rows>
      </SettingsCard>

      {waiting > 0 && (
        <SettingsCard id="ai-waiting" title={`${calls(waiting)} waiting to be filed`} subtitle="Each is filed as soon as what it waits for is put right, or forgotten on the day named." flush>
          <ul className="lib-switch-rows">
            {reasons.map((r) => (
              <li key={r.reason}>
                <p>{`${calls(r.count)}: ${r.waitsFor}`}</p>
                <p className="fx-hint">{`${r.wouldPlace}${r.forgetUntil ? ` Forgotten by ${formatDate(r.forgetUntil, { timeZone: "UTC" })}.` : ""}`}</p>
              </li>
            ))}
          </ul>
        </SettingsCard>
      )}

      {agents.length > 0 && (agents.length > 1 || noAgent) && (
        <SettingsCard id="ai-agent" title="The agent it works as" subtitle="Its name is on every page it writes, and it writes only where that agent may.">
          <ChooseForm action={setAgentAction} failed="Could not change who it acts as.">
            <Field label="Agent">
              <Select name="userId" defaultValue={named?.userId ?? ""}>
                {!named && <option value="" disabled>Choose an agent</option>}
                {named && !agents.some((a) => a.id === named.userId) && <option value={named.userId} disabled>{`${named.name} (switched off)`}</option>}
                {agents.map((a) => (
                  <option key={a.id} value={a.id}>{`${a.name} (${a.email})`}</option>
                ))}
              </Select>
            </Field>
          </ChooseForm>
        </SettingsCard>
      )}
    </>
  );
}

function Rows({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul className="lib-switch-rows" aria-label={label}>
      {(Array.isArray(children) ? children.flat() : [children]).map((row, i) => (
        <li key={i}>{row}</li>
      ))}
    </ul>
  );
}
