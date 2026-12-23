import type { Refused } from "@/lib/access/manage";
import { AI_WORDS, aiNotReady } from "@/lib/ai/client";
import type { User } from "@/lib/auth/session";
import { companyName } from "@/lib/company/name";
import type { Env } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { newId } from "@/lib/ids";
import { NETWORKS } from "@/lib/social/networks";
import { NETWORK_IDS, type NetworkId } from "@/lib/social/networks/types";
import { getPost } from "@/lib/social/posts";
import { limitsFor, type AccountForRender } from "@/lib/social/render";
import { giveBack, takeCall } from "./caps";
import { notAgreedWords } from "./customer-words";
import { fitWith, pageWordsWith, type UnknownOutcome } from "./drafter";
import { REQUEST_ID } from "./drafts";
import { NETWORK_LABEL } from "./guard";
import { buildHelperPayload } from "./prompt";
import { getVoice } from "./voice";
import { DRAFT_REFUSE, HELPER_REFUSE } from "./words";

/**
 * A helper keeps nothing and reads no material, so it needs no sighting. A repeated ask is a new ask, under the
 * caller's request id or not. Its answer is a proposal, or is refused whole.
 */
export interface HelperOptions {
  env?: Env;
  fetchImpl?: typeof fetch;
}

const requestOf = (raw: unknown): Refused | string | null =>
  raw === undefined || raw === null ? null : typeof raw === "string" && REQUEST_ID.test(raw) ? raw : { error: DRAFT_REFUSE.requestId };

async function helped<T>(db: Db, by: User, ask: (call: { requestId: string; keepForRepeat: boolean }) => Promise<Refused | UnknownOutcome | { error: string; notAsked: true } | T>, opts: HelperOptions): Promise<Refused | UnknownOutcome | T> {
  const notReady = await aiNotReady("fast", opts);
  if (notReady) return { error: AI_WORDS[notReady] };
  // Its own place under the cap, and a new id at Admin, which refuses an id it has seen and kept nothing for.
  const taken = await takeCall(db, by.id, "helper", null);
  if ("error" in taken) return taken;
  const done = await ask({ requestId: `growth.studio.helper:${by.id}:${newId("sdr")}`, keepForRepeat: false });
  if (done && typeof done === "object" && "notAsked" in done) return giveBack(db, taken).then(() => ({ error: done.error }));
  return done as Refused | UnknownOutcome | T;
}

/** Nothing is saved. */
export async function fitPost(
  db: Db,
  by: User,
  input: { postId?: unknown; text?: unknown; link?: unknown; network?: unknown; goal?: unknown; requestId?: unknown; limits?: unknown },
  opts: HelperOptions = {},
): Promise<Refused | UnknownOutcome | { text: string; count: number; limit: number; network: NetworkId }> {
  const requestId = requestOf(input.requestId);
  if (requestId && typeof requestId === "object") return requestId;
  if (typeof input.network !== "string" || !(NETWORK_IDS as readonly string[]).includes(input.network)) return { error: HELPER_REFUSE.network(String(input.network ?? "That")) };
  const network = input.network as NetworkId;
  const goal = input.goal === "version" ? "version" : "fit";
  let text = typeof input.text === "string" ? input.text : "";
  let link = typeof input.link === "string" && /^https:\/\//i.test(input.link.trim()) ? input.link.trim() : null;
  let account: AccountForRender = { network, handle: "", ...(input.limits && typeof input.limits === "object" ? { limits: input.limits as Record<string, unknown> } : {}) };
  if (typeof input.postId === "string" && input.postId) {
    const post = await getPost(db, by, input.postId);
    if (!post) return { error: "No post you can open has that id: list_posts names them." };
    const on = post.accounts.find((a) => a.network === network);
    if (!on) return { error: HELPER_REFUSE.network(NETWORK_LABEL[network]) };
    text = post.versions[network]?.text ?? post.text;
    link = post.link?.url ?? null;
    account = { network, handle: on.handle, limits: on.limits };
  }
  if (!text.trim()) return { error: HELPER_REFUSE.noWords };
  // This account's server's limit where it differs from the network's (Mastodon).
  const limit = limitsFor(NETWORKS[network], account).text.max;
  return helped(
    db,
    by,
    async (call) => {
      const payload = buildHelperPayload({ kind: "fit", company: await companyName(db), voice: await getVoice(db), network, limit, goal, text, link, notAgreed: await notAgreedWords(db) });
      const done = await fitWith(payload as typeof payload & { kind: "fit" }, by, account, { ...opts, ...call });
      return "error" in done ? done : { text: done.text, count: done.count, limit: done.limit, network };
    },
    opts,
  );
}

export async function suggestPageWords(db: Db, by: User, input: { words?: unknown; requestId?: unknown }, opts: HelperOptions = {}): Promise<Refused | UnknownOutcome | { pairs: Array<{ title: string; description: string }> }> {
  const requestId = requestOf(input.requestId);
  if (requestId && typeof requestId === "object") return requestId;
  const words = typeof input.words === "string" ? input.words : "";
  if (words.replace(/\s+/g, "").length < 20) return { error: HELPER_REFUSE.pageEmpty };
  return helped(
    db,
    by,
    async (call) => {
      const payload = buildHelperPayload({ kind: "page_words", company: await companyName(db), voice: await getVoice(db), text: words, notAgreed: await notAgreedWords(db) });
      const done = await pageWordsWith(payload as typeof payload & { kind: "page_words" }, by, { ...opts, ...call });
      return "error" in done ? done : { pairs: done.pairs };
    },
    opts,
  );
}
