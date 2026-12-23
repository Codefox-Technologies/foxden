import type { SpaceRight } from "@codefox/shared/access";
import { parseEnv } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { brainIdentity } from "@/lib/brain/identity";
import { fakeGateway, type FakeGateway, type GatewayCall, type GatewayReply } from "@/lib/ask/test-gateway";
import { invite } from "@/lib/rooms/invitees";
import { addItem } from "@/lib/rooms/items";
import { createRoom } from "@/lib/rooms/rooms";
import { asBefore0096, writeDoc } from "@/lib/test/rooms";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { post, type Clock } from "@/lib/test/visits";

/** An install without Admin and without AI: where the brain makes its own local agent. */
export const STANDALONE = parseEnv({ DATABASE_URL: process.env.DATABASE_URL ?? "postgres://x/library_test", BASE_URL: "http://127.0.0.1:3480", APP_SECRET: "a-secret-of-at-least-thirty-two-characters" });
export const allow = async () => ({ allow: true, wouldDeny: false, reason: null });

const SECURITY = "# Security\n\nAll customer data is encrypted at rest.\n\nBackups run every night and are kept for thirty days.\n";
export const PRICING = "# Pricing\n\nThe plan costs four hundred a month, billed yearly.\n";
const INTERNAL = "# Our margins\n\nThe margin on the plan is high.\n";

export interface Reader {
  id: string;
  token: string;
  name: string;
  email: string;
}

const tokenOf = (link: string) => new URL(link).pathname.split("/")[2]!;

export async function seedFollowupWorld(opts: { brainMember?: boolean } = {}) {
  const db = getDb();
  const org = await seedOrg();
  const owner = await seedPerson(org, { role: "admin", name: "Robin Grey" });
  const identity = await brainIdentity(db, org.id, { env: STANDALONE, decide: allow });
  if (!identity.ok) throw new Error("no identity");
  const members: Array<[string, SpaceRight]> = [[owner.id, "manage"]];
  if (opts.brainMember !== false) members.push([identity.userId, "edit"]);
  const space = await seedSpace(org, { kind: "client", name: "Northwind", visibility: "private", members });
  const security = await writeDoc(org, space.id, owner, "Security", SECURITY);
  const pricing = await writeDoc(org, space.id, owner, "Pricing", PRICING);
  const internal = await writeDoc(org, space.id, owner, "Our margins", INTERNAL);
  const roomId = await asBefore0096(await createRoom(db, owner, { spaceId: space.id, preset: "deal", name: "Northwind: the proposal", preparedFor: "Northwind" }));
  const items = {
    security: await addItem(db, owner, roomId, { pageId: security, version: "latest" }),
    pricing: await addItem(db, owner, roomId, { pageId: pricing, version: "latest" }),
  };
  const asReader = async (name: string, email: string, role?: string): Promise<Reader> => {
    const r = await invite(db, owner, roomId, { name, email, role, send: false });
    return { id: r.inviteeId, token: tokenOf(r.link), name, email };
  };
  const sam = await asReader("Sam Park", "sam@northwind.test");
  const alex = await asReader("Alex Moss", "alex@northwind.test");
  const preview = await asReader("Robin Grey", "robin@preview.test", "preview");
  return { db, org, owner, identity, space, roomId, pages: { security, pricing, internal }, items, readers: { sam, alex, preview } };
}

export async function askOn(clock: Clock, reader: Reader, item: string, body: string, sid?: string): Promise<string> {
  const opened = await post(clock, reader.token, "open", { sid, item });
  clock.t += 1000;
  await post(clock, reader.token, "ask", { sid: opened.sid, item, body });
  return opened.sid as string;
}

export function pagesIn(user: string): Array<{ n: number; text: string }> {
  return [...user.matchAll(/<page n="(\d+)"[^>]*>\n([\s\S]*?)\n<\/page>/g)].map((m) => ({ n: Number(m[1]), text: m[2]! }));
}

export const lineOf = (text: string) => text.split("\n").find((l) => l.trim().length > 20)!.trim();

export function draftReply(call: GatewayCall): GatewayReply {
  const pages = pagesIn(call.user);
  const questions = [...call.user.matchAll(/<question n="(\d+)"/g)].map((m) => Number(m[1]));
  const first = pages[0]!;
  const name = /Reader's first name: (\S+)/.exec(call.user)?.[1] ?? "there";
  const point = (question: number) => ({ text: `${lineOf(first.text)} That is the short answer.`, question, citations: [{ page: first.n, quote: lineOf(first.text) }] });
  return { reply: { opening: `Hello ${name}, thank you for reading.`, points: questions.length ? questions.map(point) : [point(0)], closing: "Happy to talk this week." } };
}

export function model(answer: (call: GatewayCall) => GatewayReply = draftReply): { gateway: FakeGateway; deps: { env: ReturnType<FakeGateway["env"]>; fetchImpl: typeof fetch; decide: typeof allow } } {
  const gateway = fakeGateway(answer);
  return { gateway, deps: { env: gateway.env(), fetchImpl: gateway.fetchImpl, decide: allow } };
}
