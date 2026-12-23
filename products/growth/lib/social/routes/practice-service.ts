import { createHash, randomUUID } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { SocialError } from "../errors";
import { NETWORKS } from "../networks";
import type { Audience, Figures, FiguresRead, Found, NetworkId, Outcome, Rendition, TargetCtx, VideoBytes } from "../networks/types";
import { networksOf, SERVICES, type ServiceId } from "../services";
import { fakeDir, practiceAudience, type FakeAnswer, type FakeScript } from "./fake";
import type { ConnectLink, FigureRead, PersonPlace, ServiceAccount, ServiceRoute, ServiceTarget } from "./service-kit";

/**
 * The practice posting service: it answers every call a service's route takes from `SOCIAL_FAKE_DIR`, and nothing
 * leaves the box. Chosen ONLY for a connection marked practice, and only while the folder is set; otherwise
 * `practiceServiceOff`, which publishes nothing and says so. A real connection never comes here. One file per post,
 * written only if it is not there.
 */

export const PRACTICE_SERVICE_OFF = "This posting service is a practice one, and this server has no practice network: nothing was published.";

/** Never a service's, and never sent anywhere. */
export const PRACTICE_SERVICE_KEY = "practice-service";

/** The proof that nothing went out reads it. */
export const PRACTICE_SERVICE_CALLS: Array<{ op: string; service: ServiceId; account?: string; key?: string }> = [];

export interface PracticeServiceAccount {
  /** The account's `remote_id` once added. */
  id: string;
  network: NetworkId;
  name: string;
  kind?: "profile" | "page";
  url?: string | null;
  /** `personKey`, or none: the company's. */
  person?: string | null;
  needsReconnecting?: boolean;
  boards?: Array<{ id: string; name: string }>;
}

const safe = (s: string) => s.replace(/[^\w.-]/g, "_");
const folderOf = (dir: string, service: ServiceId) => path.join(dir, "_services", service);
const accountsFile = (dir: string, service: ServiceId) => path.join(folderOf(dir, service), "accounts.json");
const postFile = (dir: string, service: ServiceId, account: string, key: string) => path.join(folderOf(dir, service), "posts", safe(account), `${safe(key)}.json`);

export function writePracticeServiceAccounts(service: ServiceId, accounts: readonly PracticeServiceAccount[], dir: string | null = fakeDir()): void {
  if (!dir) throw new SocialError("refused", PRACTICE_SERVICE_OFF);
  mkdirSync(folderOf(dir, service), { recursive: true });
  writeFileSync(accountsFile(dir, service), JSON.stringify(accounts, null, 2));
}

function listed(dir: string, service: ServiceId): PracticeServiceAccount[] {
  const file = accountsFile(dir, service);
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8")) as PracticeServiceAccount[];
  return networksOf(service).map((network) => ({ id: `practice-${network}`, network, name: `Practice ${NETWORKS[network].label}`, kind: "profile" as const }));
}

const asAccount = (a: PracticeServiceAccount): ServiceAccount => ({
  serviceId: a.id,
  network: a.network,
  kind: a.kind ?? "profile",
  name: a.name,
  url: a.url ?? null,
  needsReconnecting: Boolean(a.needsReconnecting),
  platformUserId: null,
  person: a.person ?? null,
  config: { practice: true },
});

const scriptOf = (a: ServiceTarget): FakeScript => ((a.config as { fake?: FakeScript }).fake ?? {});
const remoteIdOf = (service: ServiceId, a: ServiceTarget, key: string) => `practice:${service}:${a.serviceAccountId}:${key}`;
const urlOf = (service: ServiceId, a: ServiceTarget, key: string) => `https://practice.invalid/${service}/${a.network}/${encodeURIComponent(a.handle.replace(/^@/, ""))}/${encodeURIComponent(key)}`;
const refused = (service: ServiceId, answer: string) => `The practice ${SERVICES[service].name} refused this (${answer}).`;

/** Only if none is there, whole or not at all. */
function writeOnce(file: string, body: string): boolean {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID()}.part`;
  writeFileSync(tmp, body);
  try {
    linkSync(tmp, file);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    return false;
  } finally {
    unlinkSync(tmp);
  }
}

function attempt(dir: string, service: ServiceId, account: string, key: string): number {
  const file = `${postFile(dir, service, account, key)}.attempts`;
  mkdirSync(path.dirname(file), { recursive: true });
  const n = existsSync(file) ? Number(readFileSync(file, "utf8")) || 0 : 0;
  writeFileSync(file, String(n + 1));
  return n;
}

export function practiceService(service: ServiceId, real: Pick<ServiceRoute, "connectsOneNetwork" | "boards">): ServiceRoute {
  const dir = (): string => {
    const d = fakeDir();
    if (!d) throw new SocialError("refused", PRACTICE_SERVICE_OFF);
    return d;
  };
  const call = (op: string, account?: string, key?: string) => PRACTICE_SERVICE_CALLS.push({ op, service, ...(account ? { account } : {}), ...(key ? { key } : {}) });
  const reached = new Set(networksOf(service));
  const route: ServiceRoute = {
    id: service,
    hosts: [],
    connectsOneNetwork: real.connectsOneNetwork,
    async checkKey() {
      call("check_key");
      dir();
      return { works: true, detail: null };
    },
    async listAccounts() {
      call("list");
      return listed(dir(), service).filter((a) => reached.has(a.network)).map(asAccount);
    },
    async getAccount(_key, a) {
      call("get", a.serviceAccountId);
      const said = scriptOf(a).identify ?? "ok";
      if (said !== "ok") throw new SocialError(said, refused(service, said));
      const there = listed(dir(), service).find((x) => x.id === a.serviceAccountId);
      if (there?.needsReconnecting) throw new SocialError("auth", `The practice ${SERVICES[service].name} says to reconnect this account there.`);
      return there ? asAccount(there) : { serviceId: a.serviceAccountId, network: a.network, kind: "profile", name: a.handle, url: null, needsReconnecting: false, platformUserId: null, person: null, config: { practice: true } };
    },
    async publish(_key, a, r: Rendition, t: TargetCtx, _bytesOf, now: Date = new Date(), videoOf?: VideoBytes): Promise<Outcome> {
      call("publish", a.serviceAccountId, t.key);
      const d = fakeDir();
      if (!d) return { kind: "refused", detail: PRACTICE_SERVICE_OFF };
      // Read through part by part and only counted.
      if (r.video && t.stage.videoRead === undefined) {
        if (!videoOf) return { kind: "refused", detail: "The post's video could not be read." };
        const source = await videoOf.video(r.video.videoId);
        let read = 0;
        for await (const chunk of source.chunks()) read += chunk.length;
        if (read !== source.size) return { kind: "transient", detail: "The practice service read less of the video than it is." };
        await t.saveStage({ ...t.stage, videoRead: read });
      }
      if (r.document && t.stage.documentRead === undefined) {
        if (!videoOf?.document) return { kind: "refused", detail: "The post's PDF could not be read." };
        const source = await videoOf.document(r.document.documentId);
        let read = 0;
        for await (const chunk of source.chunks()) read += chunk.length;
        if (read !== source.size) return { kind: "transient", detail: "The practice service read less of the PDF than it is." };
        await t.saveStage({ ...t.stage, documentRead: read });
      }
      const script = scriptOf(a);
      const answers = script.publish?.length ? script.publish : (["ok"] as FakeAnswer[]);
      const answer = answers[Math.min(attempt(d, service, a.serviceAccountId, t.key), answers.length - 1)]!;
      if (answer === "dropped") return { kind: "in_doubt", detail: "The practice service did not answer." };
      if (answer !== "ok" && answer !== "lost") return { kind: answer, detail: refused(service, answer), ...(answer === "rate_limited" ? { retryAfter: new Date(now.getTime() + 60_000) } : {}) };
      writeOnce(
        postFile(d, service, a.serviceAccountId, t.key),
        JSON.stringify({ service, account: a.serviceAccountId, network: a.network, key: t.key, post: t.postId, text: r.text, ...(r.parts ? { parts: r.parts.map((x) => x.text) } : {}), images: r.images.map((i) => ({ image: i.imageId, alt: i.alt })), ...(r.comment?.text ? { comment: r.comment.text } : {}), ...(r.document ? { document: { id: r.document.documentId, title: r.document.title, pages: r.document.pages } } : {}), ...(r.video ? { video: { id: r.video.videoId, bytes: r.video.bytes, as: r.video.way } } : {}), at: now.toISOString() }),
      );
      if (answer === "lost") return { kind: "in_doubt", detail: "The practice service took it, and its answer was lost." };
      return { kind: "published", remoteId: remoteIdOf(service, a, t.key), url: urlOf(service, a, t.key), at: now };
    },
    async find(_key, a, t): Promise<Found> {
      call("find", a.serviceAccountId, t.key);
      const d = fakeDir();
      if (!d) return "cannot_tell";
      const seen = scriptOf(a).find ?? "visible";
      if (seen === "cannot_tell") return "cannot_tell";
      const file = postFile(d, service, a.serviceAccountId, t.key);
      if (seen === "hidden" || !existsSync(file)) return "absent";
      const rec = JSON.parse(readFileSync(file, "utf8")) as { at: string };
      return { found: { remoteId: remoteIdOf(service, a, t.key), url: urlOf(service, a, t.key), at: new Date(rec.at) } };
    },
    async figures(_key, a, reads: readonly FigureRead[]): Promise<FiguresRead> {
      call("figures", a.serviceAccountId);
      dir();
      const said = scriptOf(a).figures ?? "ok";
      if (said !== "ok") throw new SocialError(said, refused(service, said));
      const out: FiguresRead = new Map();
      const now = Date.now();
      for (const { remoteId, at } of reads) {
        const hours = at ? Math.max(0, (now - at.getTime()) / 3_600_000) : 0;
        const seed = createHash("sha256").update(remoteId).digest()[0]! / 255;
        const grow = (k: number) => Math.floor(k * (1 + seed) * Math.log1p(hours));
        const figs: Figures = {};
        for (const f of NETWORKS[a.network].limits.figures) figs[f] = grow({ likes: 3, favourites: 3, reposts: 1, boosts: 1, replies: 0.5, quotes: 0.3, saves: 0.4, impressions: 60, members_reached: 40, reactions: 3, comments: 0.6, clicks: 2, views: 50, unique_views: 30, shares: 0.5, reach: 35 }[f] ?? 1);
        out.set(remoteId, figs);
      }
      return out;
    },
    async audience(_key, a, now = new Date()): Promise<Audience> {
      call("audience", a.serviceAccountId);
      dir();
      const said = scriptOf(a).audience ?? "ok";
      if (said === "none") return { followers: null };
      if (said !== "ok") throw new SocialError(said, refused(service, said));
      return practiceAudience(a.serviceAccountId, now, a.network);
    },
    async connectLink(): Promise<ConnectLink> {
      call("connect_link");
      dir();
      return { error: `The practice ${SERVICES[service].name} has no page to connect accounts on: the accounts it holds are listed here.` };
    },
    async removePerson(_key, person: PersonPlace) {
      call("remove_person", person.key);
      dir();
      return "removed";
    },
  };
  if (real.boards) {
    route.boards = async (_key, a) => {
      call("boards", a.serviceAccountId);
      const there = listed(dir(), service).find((x) => x.id === a.serviceAccountId);
      return there?.boards ?? [{ id: "practice-board", name: "Practice board" }];
    };
  }
  return route;
}

/**
 * A database restored from the preview onto a real box: it never reaches a real service with its made-up key. The
 * daily check answers each account as it was.
 */
export function practiceServiceOff(service: ServiceId, real: Pick<ServiceRoute, "connectsOneNetwork">): ServiceRoute {
  const off = () => new SocialError("refused", PRACTICE_SERVICE_OFF);
  return {
    id: service,
    hosts: [],
    connectsOneNetwork: real.connectsOneNetwork,
    checkKey: async () => ({ works: false, detail: PRACTICE_SERVICE_OFF }),
    listAccounts: async () => {
      throw off();
    },
    getAccount: async (_key, a) => ({ serviceId: a.serviceAccountId, network: a.network, kind: "profile", name: a.handle, url: null, needsReconnecting: false, platformUserId: null, person: null, config: { practice: true } }),
    publish: async () => ({ kind: "refused", detail: PRACTICE_SERVICE_OFF }),
    find: async () => "cannot_tell",
    figures: async () => {
      throw off();
    },
    audience: async () => {
      throw off();
    },
    connectLink: async () => ({ error: PRACTICE_SERVICE_OFF }),
    boards: async () => {
      throw off();
    },
    removePerson: async () => ({ byHand: PRACTICE_SERVICE_OFF }),
  };
}
