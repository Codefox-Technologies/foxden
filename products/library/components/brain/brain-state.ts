/**
 * What Settings, Brain says first (display only): each part's state (on, off, or on and waiting for something, with
 * the one thing that clears it) and the page's summary, problems first. Pure: BrainSettings.tsx reads the facts and
 * hands them here, so the rules are tested without a database (brain-state.test.ts).
 */
import { CAPABILITIES, partTitle, type BrainCapability, type BrainWords } from "@/lib/brain/settings";
import type { MomentView } from "@/lib/brain/moments/status";
import { MOMENTS } from "@/lib/brain/moments/registry";
import { MOMENT_WAIT_SHORT, runReasonWords } from "./brain-words";

export type PartTone = "on" | "off" | "waiting";

/** Something a part waits for, and the one action that clears it (a link on this page, or who does it). */
export interface Wait {
  words: string;
  action?: { label: string; href?: string };
}

export interface BrainFacts {
  on: Record<BrainCapability, boolean>;
  /** A model is served: Admin connected and holding a key (`aiReady`), not only connected. */
  aiOn: boolean;
  /** Admin is connected, so a part waiting on AI waits for a key there. */
  aiConnected: boolean;
  /** "later": no agent yet, and Vulpes makes its own the first time the brain needs one (no Foxden Admin). */
  identity: "named" | "none" | "suspended" | "later";
  arctic: boolean;
  fennec: boolean;
  cape: boolean;
  admin: boolean;
  /** Admin's page for the server while it is connected (`serverSetupUrl`): where what the server lacks is set up. */
  setupUrl?: string | null;
}

/**
 * Who clears what the server lacks, as the one action beside it: Admin's server page, linked, while Admin is connected;
 * alone, whoever looks after the server (there is no page here that sets it).
 */
const operator = (f: BrainFacts): { label: string; href?: string } =>
  f.setupUrl ? { label: "Set it up in Foxden Admin", href: f.setupUrl } : { label: "Whoever looks after the server sets it up." };

/** What a part waits for now; for a part that is off, what it would wait for once switched on. */
export function partWaits(capability: BrainCapability, f: BrainFacts): Wait[] {
  const out: Wait[] = [];
  if (f.identity === "none") out.push({ words: "No agent is named for the brain to act as.", action: { label: "Choose an agent", href: "#brain-identity" } });
  if (f.identity === "suspended") out.push({ words: "The brain's agent is switched off.", action: { label: "Choose another agent", href: "#brain-identity" } });
  if (CAPABILITIES[capability].ai === "required" && !f.aiOn) out.push({ words: f.aiConnected ? "It needs AI and waits for an AI key in Foxden Admin." : "It needs AI, which is not connected yet.", action: operator(f) });
  if (capability === "listen" && !f.arctic) out.push({ words: "Arctic is not paired, so no calls arrive.", action: operator(f) });
  if (capability === "listen" && f.arctic && !f.fennec) out.push({ words: "Fennec is not paired, so a call cannot be placed in a space.", action: operator(f) });
  if (capability === "moments" && !f.admin) out.push({ words: "Foxden Admin is not connected, so no events arrive.", action: operator(f) });
  return out;
}

export function partTone(capability: BrainCapability, f: BrainFacts): PartTone {
  if (!f.on[capability]) return "off";
  return partWaits(capability, f).length ? "waiting" : "on";
}

/**
 * What a moment that is on waits for, short, and where on the page it is put right: the part it needs, or the moment
 * itself. A phone call is filed as call notes are, through Fennec, so it can wait on either (lib/brain/moments/status.ts).
 */
export function momentWait(m: Pick<MomentView, "id" | "waitingFor">, f: BrainFacts, words: BrainWords): { words: string; href: string } {
  const here = `#brain-moment-${m.id}`;
  switch (m.waitingFor) {
    case "needs-part":
      return { words: MOMENT_WAIT_SHORT["needs-part"](partTitle("page", words)), href: "#brain-page" };
    case "switched-off":
      return { words: MOMENT_WAIT_SHORT["needs-calls"](partTitle("listen", words)), href: "#brain-listen" };
    case "not-linked":
      return { words: MOMENT_WAIT_SHORT["not-linked"](m.id === "cape-calls" && f.cape ? "Fennec" : MOMENTS[m.id].needs.product), href: here };
    case "not-delivered":
      return { words: MOMENT_WAIT_SHORT["not-delivered"](), href: here };
    case "identity":
      return { words: MOMENT_WAIT_SHORT.identity(), href: "#brain-identity" };
    default:
      return { words: MOMENT_WAIT_SHORT["not-paired"](), href: here };
  }
}

/** One moment's state: off unless both the part and the moment are on; waiting while it waits for anything. */
export function momentTone(m: Pick<MomentView, "on" | "waitingFor">): PartTone {
  if (!m.on) return "off";
  return m.waitingFor ? "waiting" : "on";
}

export interface Problem {
  tone: "danger" | "warning";
  title: string;
  detail?: string;
  action?: { label: string; href?: string };
}

/** Runs worth a look: failed, or stopped for want of something (AI, an agent, steps), within the last week. */
export function runNeedsLook(r: { status: string; reason: string | null; aiFailure: string | null; startedAt: Date }, now: Date): boolean {
  if (now.getTime() - r.startedAt.getTime() > 7 * 86_400_000) return false;
  if (r.status === "failed") return true;
  return r.status === "stopped" && (!!r.aiFailure || r.reason === "cap" || r.reason === "ai-off" || r.reason === "identity");
}

/**
 * Everything on the page that needs a person, most serious first: no agent (nothing runs), each part or moment that
 * is on and waiting, calls waiting to be filed, and runs that failed or stopped short this week.
 */
export function brainProblems(
  f: BrainFacts,
  words: BrainWords,
  more: {
    moments: Array<Pick<MomentView, "id" | "name" | "on" | "waitingFor">>;
    waitingCalls: number;
    /** The most common reason calls wait, with how many: the summary's second line. */
    waitingMost?: { count: number; waitsFor: string } | null;
    runs: Array<{ capability: BrainCapability; status: string; reason: string | null; aiFailure: string | null; startedAt: Date; space: { name: string } | null }>;
    failureWords: Record<string, string>;
    when: (d: Date) => string;
    now: Date;
  },
): Problem[] {
  const out: Problem[] = [];
  const anyOn = Object.values(f.on).some(Boolean);
  if (anyOn && f.identity === "none") out.push({ tone: "danger", title: "Nothing runs: no agent is named for the brain", action: { label: "Choose an agent", href: "#brain-identity" } });
  if (anyOn && f.identity === "suspended") out.push({ tone: "danger", title: "Nothing runs: the brain's agent is switched off", action: { label: "Choose another agent", href: "#brain-identity" } });
  for (const c of Object.keys(f.on) as BrainCapability[]) {
    if (!f.on[c]) continue;
    for (const w of partWaits(c, f).filter((x) => x.action?.href !== "#brain-identity")) {
      out.push({ tone: "warning", title: `${partTitle(c, words)}: waiting`, detail: w.words, action: { label: "Go to it", href: `#brain-${c}` } });
    }
  }
  for (const m of more.moments) {
    // An agent missing, or Admin not connected, is said once above, for the whole brain or its moments part.
    if (!m.on || !m.waitingFor || m.waitingFor === "identity" || m.waitingFor === "not-paired") continue;
    const wait = momentWait(m, f, words);
    out.push({ tone: "warning", title: `${m.name}: waiting`, detail: wait.words, action: { label: "Go to it", href: wait.href } });
  }
  if (more.waitingCalls > 0) {
    out.push({ tone: "warning", title: `${more.waitingCalls} ${more.waitingCalls === 1 ? "call is" : "calls are"} waiting to be filed`, detail: more.waitingMost && more.waitingMost.count < more.waitingCalls ? `${more.waitingMost.count} of them: ${more.waitingMost.waitsFor}` : (more.waitingMost?.waitsFor ?? "Each says what it waits for."), action: { label: "See why", href: "#brain-calls-waiting" } });
  }
  for (const r of more.runs.filter((r) => runNeedsLook(r, more.now)).slice(0, 3)) {
    const why = runReasonWords(r.reason, r.aiFailure, more.failureWords);
    out.push({
      tone: "warning",
      title: `${partTitle(r.capability, words)} ${r.status} ${more.when(r.startedAt)}`,
      detail: [r.space?.name, why ? `${why.charAt(0).toUpperCase()}${why.slice(1)}.` : null].filter(Boolean).join(": ") || undefined,
      action: { label: "Run log", href: "#brain-runs" },
    });
  }
  return out;
}

/** The summary's headline: stopped, needs you, working, or off, from the problems found. */
export function brainHeadline(f: BrainFacts, problems: Problem[]): { tone: "danger" | "warning" | "success" | "neutral"; title: string } {
  const on = Object.values(f.on).filter(Boolean).length;
  const total = Object.keys(f.on).length;
  if (!on) return { tone: "neutral", title: "The brain is off" };
  if (problems.some((p) => p.tone === "danger")) return { tone: "danger", title: "The brain is stopped" };
  if (problems.length) return { tone: "warning", title: `The brain is working, and ${problems.length === 1 ? "one thing needs" : `${problems.length} things need`} you` };
  return { tone: "success", title: on === total ? "The brain is working" : `The brain is working: ${on} of ${total} parts on` };
}
