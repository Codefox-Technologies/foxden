import { iso, strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { checkAdAccount, disconnectAdAccount, listAdAccounts, setAccountUses, USES, type AccountView } from "@/lib/paid/accounts";
import { APP_STATE_WORDS, connectTiles, zernioSetup } from "@/lib/paid/apps";
import { LIMITS } from "@/lib/paid/platforms/limits";
import { answer, CHANGE, confirmProp, DESTROY, OUTWARD, READ, refuse, type Tool } from "./kit";

/**
 * No tool connects an account (a person's sign-in at the platform's own consent page) or sets a platform's secret;
 * none answers a token or a secret: what is set is said, never its value.
 */

const ACCOUNT_ID = { type: "string", description: "The ad account's id (aac_...), from list_ad_accounts" } as const;

export const adAccountOut = (a: AccountView) => ({
  account_id: a.id,
  platform: a.platform,
  platform_name: a.platformLabel,
  practice: a.practice,
  through: a.via,
  remote_id: a.remoteId,
  name: a.name,
  currency: a.currency,
  time_zone: a.timeZone,
  uses: a.uses,
  state: a.state,
  words: a.words,
  problem: a.problem,
  terms_ticked: a.termsTick.asked ? a.termsTick.at !== null : null,
  connected_by: a.connectedBy,
  connected_by_left: a.connectedByLeft,
  connected_at: iso(a.connectedAt),
  checked_at: iso(a.checkedAt),
  expires_at: iso(a.expiresAt),
});

const listAdPlatforms: Tool = {
  def: {
    name: "list_ad_platforms",
    title: "List the ad platforms and what this server lacks",
    description:
      "List Google Ads, Meta, LinkedIn and Microsoft Advertising (and the practice platform where this server has one): " +
      "each is reached through Zernio's Ads API with the company's one Zernio key, so no platform approval is needed. Says " +
      "whether an account can be connected now and, if not, why; whether the key is set and works (never its value: a " +
      "person sets it on Settings, Connections); and each platform's declared limits for audiences (people per batch, " +
      "the matched floor, how long matching takes). Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => {
    const db = getDb();
    const [tiles, zernio] = await Promise.all([connectTiles(db), zernioSetup(db)]);
    const keyWords = APP_STATE_WORDS[zernio.state];
    return answer({
      service: {
        name: "Zernio",
        key: keyWords,
        ...(zernio.detail ? { refused: zernio.detail } : {}),
        set_on: "Settings, Connections, by a person (no tool carries a key)",
        social_networks_key_offered: zernio.socialHasKey,
      },
      platforms: tiles.map((t) => {
        const limits = t.platform === "practice" ? null : LIMITS[t.platform];
        return {
          platform: t.platform,
          name: t.label,
          connect: t.how,
          can_connect: t.unavailable === null,
          ...(t.unavailable ? { why_not: t.unavailable } : {}),
          connected_on: "Ad accounts, by a person who can manage the app (no tool connects an account)",
          ...(limits ? { through: "Zernio", server_setup: keyWords, set_on: "Settings, Connections, by a person (no tool carries a key)" } : {}),
          ...(limits ? { limits: { people_per_batch: limits.audienceBatch, matched_needed: limits.minMatched, matching_takes: limits.matchWait, list_life: limits.listLifeWords } } : {}),
        };
      }),
    });
  },
};

const listAdAccountsTool: Tool = {
  def: {
    name: "list_ad_accounts",
    title: "List the ad accounts",
    description:
      "List the company's ad accounts: each account_id, platform, name and id at the platform, what it is used for " +
      "(audiences, conversions, spend), its currency and time zone, its state in words (Ready, Expires in 6 days, Needs " +
      "reconnecting, Accept the platform's terms) with what is wrong and what to do, and who connected it. A practice " +
      "account sends nothing anywhere. Never a token. Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => answer({ accounts: (await listAdAccounts(getDb())).map(adAccountOut) }),
};

const checkAdAccountTool: Tool = {
  def: {
    name: "check_ad_account",
    title: "Check an ad account at its platform",
    description:
      "Read one ad account at its platform again: its currency, time zone, the customer-list terms and whether it may use " +
      "customer lists. A connection the platform ended is marked as needing reconnecting (a person reconnects it on Ad " +
      `accounts); a platform that does not answer changes nothing. Sends no one. A person who can manage ${HEAD.name} only (never ` +
      "an agent). Returns the account as it now stands.",
    inputSchema: { type: "object", properties: { account_id: ACCOUNT_ID }, required: ["account_id"] },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const done = await checkAdAccount(getDb(), ctx.user, strArg(args.account_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ account: adAccountOut(done) });
  },
};

const setAdAccountUses: Tool = {
  def: {
    name: "set_ad_account_uses",
    title: "Say what an ad account is used for",
    description: "Set which of audiences, conversions and spend an ad account is used for, as a person who can manage the app. An empty list stops all three without disconnecting it. Returns the account as it now stands.",
    inputSchema: {
      type: "object",
      properties: { account_id: ACCOUNT_ID, uses: { type: "array", items: { type: "string", enum: [...USES] }, description: "Any of audiences, conversions, spend" } },
      required: ["account_id", "uses"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await setAccountUses(getDb(), ctx.user, strArg(args.account_id), args.uses);
    if (isRefused(done)) return refuse(done.error);
    return answer({ account: adAccountOut(done) });
  },
};

const disconnectAdAccountTool: Tool = {
  def: {
    name: "disconnect_ad_account",
    title: "Disconnect an ad account",
    description:
      "Disconnect an ad account, as a person who can manage the app: the app stops using it, and when it was its sign-in's " +
      "last account the sign-in's sealed credentials are deleted at once. Lists already at the platform stay there until " +
      "the company removes them. Cannot be undone here: a person connects it again on Ad accounts.",
    inputSchema: { type: "object", properties: { account_id: ACCOUNT_ID, ...confirmProp("account_id") }, required: ["account_id", "confirm"] },
    annotations: DESTROY,
    confirm: { arg: "account_id" },
  },
  handler: async (ctx, args) => {
    const done = await disconnectAdAccount(getDb(), ctx.user, strArg(args.account_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ account_id: strArg(args.account_id), disconnected: done.disconnected, sign_in_ended: done.connectionEnded });
  },
};

export const paidAccountTools: readonly Tool[] = [listAdPlatforms, listAdAccountsTool, checkAdAccountTool, setAdAccountUses, disconnectAdAccountTool];
