import { iso, strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { getDb } from "@/lib/db/client";
import { accountAudience, type AudienceView } from "@/lib/social/audience";
import { setSignature, signaturesOf } from "@/lib/social/signatures";
import { checkAccount, connectByHand, disconnectAccount, getAccount, listAccounts, setAccountPlace, viewOf, type AccountView } from "@/lib/social/accounts";
import { NETWORKS } from "@/lib/social/networks";
import { NETWORK_IDS } from "@/lib/social/networks/types";
import { connectTiles } from "@/lib/social/tiles";
import { SOCIAL_REFUSE, WHOSE, type Whose } from "@/lib/social/words";
import { ADD, answer, CHANGE, confirmProp, DESTROY, OUTWARD, READ, refuse, type Tool } from "./kit";
import { APP_SLOTS, appState, clearApp } from "@/lib/social/clients";
import { checkSlot } from "@/lib/social/app-checks";
import { addServiceAccounts, chosenService, listServiceAccounts, opaqueServiceId, removeService, serviceBoards } from "@/lib/social/service-accounts";
import { networksOf, reachOf, SERVICE_IDS, SERVICES } from "@/lib/social/services";
import { findHandles } from "@/lib/social/handles";

/**
 * None signs an account in: that hands over a password, a token or a sign-in, which no tool carries. A tool adds only
 * the posting service's accounts, signed in at the service, whose key the install holds. None answers a credential:
 * what is set is said, never its value.
 */

const ACCOUNT_ID = { type: "string", description: "The account's id (sac_...), from list_social_accounts" } as const;

export const accountOut = (a: AccountView) => ({
  account_id: a.id,
  network: a.network,
  kind: a.kind,
  whose: a.whose,
  owner: a.ownerName,
  handle: a.handle,
  display_name: a.displayName,
  profile_url: a.profileUrl,
  state: a.state,
  words: a.words,
  problem: a.sentence,
  practice: a.practice,
  can_post: a.canPost,
  expires_at: iso(a.expiresAt),
  connected_by: a.connectedByName,
  connected_at: iso(a.connectedAt),
  checked_at: iso(a.checkedAt),
  ...(a.service ? { through: SERVICES[a.service].name } : {}),
  ...(a.place ? { posts_to: a.place } : {}),
});

const listNetworks: Tool = {
  def: {
    name: "list_social_networks",
    title: "List the social networks and what each takes",
    description:
      "List each social network posts can go to (Bluesky, Mastodon, LinkedIn, Facebook, Instagram): whether this install " +
      "can connect it now and how, what is set up for it (never a value: an app's secret is set by a person on Settings, " +
      "Connections), its declared limits (text length and how it is counted, pictures, alt text, how a link travels) " +
      "and the figures it gives back. Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => {
    const tiles = await connectTiles(getDb());
    const apps = Object.fromEntries(await Promise.all(Object.entries(APP_SLOTS).map(async ([name, slot]) => [name, await appState(getDb(), slot)] as const)));
    return answer({
      apps: Object.entries(apps).map(([name, a]) => ({ app: name, set: a.set, state: a.state, ...(a.detail ? { said: a.detail } : {}), set_on: "Settings, Connections, by a person who can manage the app (no tool carries a secret)" })),
      networks: NETWORK_IDS.map((id) => {
        const n = NETWORKS[id];
        // Another network has no tile of its own: it is only ever posted to by hand (add_by_hand_account).
        const tile = tiles.find((t) => t.network === id) ?? { how: "Posted to by hand: add_by_hand_account adds it.", unavailable: null };
        return {
          network: id,
          label: n.label,
          kinds: n.kinds,
          connect: tile.how,
          can_connect: tile.unavailable === null,
          ...(tile.unavailable ? { why_not: tile.unavailable } : {}),
          connected_on: "Social, Accounts, by a person (no tool connects an account)",
          limits: {
            text_max: n.limits.text.max,
            counted_as: n.limits.text.count,
            ...(n.limits.text.maxBytes ? { text_max_bytes: n.limits.text.maxBytes } : {}),
            pictures_max: n.limits.images.max,
            picture_required: n.limits.images.required,
            picture_types: n.limits.images.types,
            alt_text_max: n.limits.alt?.max ?? null,
            link: n.limits.link,
            ...(n.limits.postsPerDay ? { posts_per_day: n.limits.postsPerDay.max } : {}),
          },
          figures: n.limits.figures.map((f) => ({ figure: f, label: n.figureWords[f]?.label ?? f })),
        };
      }),
    });
  },
};

const listSocialAccounts: Tool = {
  def: {
    name: "list_social_accounts",
    title: "List the social accounts posts can go to",
    description:
      "List the social accounts posts go to, and which need reconnecting: the company's, your own, or (a person who can " +
      "manage the app) everyone's. Each with its account_id, network, profile or page, whose it is, handle, state in words " +
      "(Connected, Expires in 6 days, Needs reconnecting), what is wrong and what to do, and whether posts can go to it now. " +
      "A practice account publishes nothing. Changes nothing.",
    inputSchema: { type: "object", properties: { whose: { type: "string", enum: [...WHOSE], description: "company, mine, or everyone (the default)" } } },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const whose = args.whose === undefined ? "everyone" : WHOSE.find((w) => w === args.whose);
    if (!whose) return refuse(`whose is one of ${WHOSE.join(", ")}.`);
    return answer({ accounts: (await listAccounts(getDb(), ctx.user, { whose: whose as Whose })).map(accountOut) });
  },
};

/** Gaps as null with their reason, never a zero, never summed across accounts. */
export const audienceOut = (v: AudienceView) => ({
  read: v.notRead === null,
  ...(v.notRead ? { not_read: v.notRead } : {}),
  latest: v.latest ? { day: v.latest.day, followers: v.latest.followers, following: v.latest.following, posts: v.latest.posts, read_at: iso(v.latest.readAt) } : null,
  ...(v.lastNote ? { last_read_failed: { day: v.lastNote.day, why: v.lastNote.note } } : {}),
  change: v.changes.map((c) => ({ days: c.days, by: c.by, since: c.since, ...(c.by === null ? { why: "No count was read on or just before that day." } : {}) })),
  days_without_a_count: v.missed,
  days: v.days.map((d) => ({ day: d.day, followers: d.followers, ...(d.note ? { why: d.note } : {}) })),
});

const getSocialAccount: Tool = {
  def: {
    name: "get_social_account",
    title: "Get one social account",
    description:
      "Get one social account by its account_id: its network, whose it is, its handle, its state in words, what is wrong and what to do, and whether posts can go to it now. " +
      "With it, its signature (added after every post to it) and its followers: the latest daily count (and accounts followed and posts where its network counts them), the change over 7, 30 and 90 days, " +
      "and each of the last 90 days, a day without a count as null with why (never 0). A network that gives no follower count says why. Changes nothing.",
    inputSchema: { type: "object", properties: { account_id: ACCOUNT_ID }, required: ["account_id"] },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const a = await getAccount(getDb(), ctx.user, strArg(args.account_id));
    if (!a) return refuse(SOCIAL_REFUSE.notFound);
    const audience = await accountAudience(getDb(), ctx.user, a.id);
    const signature = a.whose === "someone" ? undefined : ((await signaturesOf(getDb(), [a.id])).get(a.id) ?? null);
    return answer({ account: accountOut(a), ...(signature === undefined ? {} : { signature }), ...(audience ? { followers: audienceOut(audience) } : {}) });
  },
};

const checkSocialAccount: Tool = {
  def: {
    name: "check_social_account",
    title: "Check a social account works now",
    description:
      "Check one account now: it signs in to its network again and reads who it is. A dead connection is marked broken " +
      "(a person signs in to it again on Social, Accounts); a network that does not answer changes nothing. " +
      "Publishes nothing. Returns the account as it now stands.",
    inputSchema: { type: "object", properties: { account_id: ACCOUNT_ID }, required: ["account_id"] },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const done = await checkAccount(getDb(), strArg(args.account_id), { by: ctx.user });
    if (isRefused(done)) return refuse(done.error);
    return answer({ account: accountOut(viewOf(done, ctx.user)) });
  },
};

const disconnectSocialAccount: Tool = {
  def: {
    name: "disconnect_social_account",
    title: "Disconnect a social account",
    description:
      "Disconnect one account: its sign-in is deleted and nothing more is published to it; its posts stay, with where they " +
      "went. The company's, by a person who can manage the app; a person's own, by them or a manager. Connecting it again " +
      "is a person's, on Social, Accounts. Pass confirm equal to account_id.",
    inputSchema: { type: "object", properties: { account_id: ACCOUNT_ID, ...confirmProp("account_id") }, required: ["account_id", "confirm"] },
    annotations: DESTROY,
    confirm: { arg: "account_id" },
  },
  handler: async (ctx, args) => {
    const done = await disconnectAccount(getDb(), ctx.user, strArg(args.account_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ account: accountOut(viewOf(done, ctx.user)) });
  },
};

const APP_NAMES = Object.keys(APP_SLOTS) as Array<keyof typeof APP_SLOTS>;
const APP_PARAM = { type: "string", enum: [...APP_NAMES], description: "Which app: linkedinProfiles, linkedinPages, meta or service" } as const;

const checkNetworkApp: Tool = {
  def: {
    name: "check_social_network_app",
    title: "Check a social network's app works",
    description: "Check one network app this install set up (LinkedIn's for profiles or pages, Meta's, the posting service's key) with its network now, and keep what it said. A person who can manage the app. Returns its state, never its secret.",
    inputSchema: { type: "object", properties: { app: APP_PARAM }, required: ["app"] },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const name = APP_NAMES.find((n) => n === args.app);
    if (!name) return refuse(`app is one of ${APP_NAMES.join(", ")}.`);
    const done = await checkSlot(getDb(), ctx.user, name);
    return isRefused(done) ? refuse(done.error) : answer({ app: name, set: done.set, state: done.state, ...(done.detail ? { said: done.detail } : {}) });
  },
};

const removeNetworkApp: Tool = {
  def: {
    name: "remove_social_network_app",
    title: "Remove a social network's app",
    description: "Remove one network app this install set up: accounts it signed in stay until their next check, then need a new sign-in. A person who can manage the app; setting one up again is a person's, on Settings, Connections. Pass confirm equal to app.",
    inputSchema: { type: "object", properties: { app: APP_PARAM, ...confirmProp("app") }, required: ["app", "confirm"] },
    annotations: DESTROY,
    confirm: { arg: "app" },
  },
  handler: async (ctx, args) => {
    const name = APP_NAMES.find((n) => n === args.app);
    if (!name) return refuse(`app is one of ${APP_NAMES.join(", ")}.`);
    // Its accounts stop, each saying why; confirm is the tool's deliberate tick.
    const done = name === "service" ? await removeService(getDb(), ctx.user, { stopOld: true }) : await clearApp(getDb(), ctx.user, APP_SLOTS[name]);
    return isRefused(done) ? refuse(done.error) : answer({ app: name, set: done.set, state: done.state });
  },
};

const WHOSE_PARAM = { type: "string", enum: ["company", "own"], description: "company (the default; a person who can manage the app) or own: your own accounts, in your own place at the service" } as const;
const whoseOf = (v: unknown): "company" | "own" | null => (v === undefined || v === "company" ? "company" : v === "own" ? "own" : null);

const listServiceAccountsTool: Tool = {
  def: {
    name: "list_service_accounts",
    title: "List the posting service's accounts",
    description:
      "List the accounts connected at the company's posting service (Upload-Post, Outstand or Zernio, whichever it " +
      "chose), on every network it reaches (TikTok, YouTube, X, Threads, Pinterest, LinkedIn, Facebook, " +
      "Instagram and the rest): each with its network, name, whether it is a page, whether the service says it needs " +
      "reconnecting there, and whether it is added here already. The company's (a person who can manage the app), or " +
      "with whose own, your own. Adds nothing.",
    inputSchema: { type: "object", properties: { whose: WHOSE_PARAM } },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const whose = whoseOf(args.whose);
    if (!whose) return refuse("whose is company or own.");
    const done = await listServiceAccounts(getDb(), ctx.user, { whose });
    if (isRefused(done)) return refuse(done.error);
    return answer({
      service: SERVICES[done.service].name,
      accounts: done.accounts.map((a) => ({ service_account_id: opaqueServiceId(a.serviceId), network: a.network, kind: a.kind, name: a.name, profile_url: a.url, needs_reconnecting_at_service: a.needsReconnecting, added: a.added, ...(a.addable ? {} : { not_addable: a.why }) })),
      next: `add_service_accounts with the ids to add; list_social_accounts then shows them as ${whose === "own" ? "yours" : "the company's"}.`,
    });
  },
};

const addServiceAccountsTool: Tool = {
  def: {
    name: "add_service_accounts",
    title: "Add the posting service's accounts",
    description:
      "Add accounts connected at the company's posting service as the company's (or, with whose own, as your own): posts " +
      "to them go through the service at their planned time, held and released as every other post. One added already " +
      "is mended, never doubled; one added through the company's earlier service is moved to this one. Returns how many " +
      "were added.",
    inputSchema: {
      type: "object",
      properties: { service_account_ids: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 50, description: "The service's account ids, from list_service_accounts" }, whose: WHOSE_PARAM },
      required: ["service_account_ids"],
    },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const whose = whoseOf(args.whose);
    if (!whose) return refuse("whose is company or own.");
    const ids = Array.isArray(args.service_account_ids) ? args.service_account_ids.filter((x): x is string => typeof x === "string") : [];
    const done = await addServiceAccounts(getDb(), ctx.user, ids, { whose });
    if (isRefused(done)) return refuse(done.error);
    return answer({ added: done.added, names: done.names, next: `list_social_accounts shows them as ${whose === "own" ? "yours" : "the company's"}.` });
  },
};

const listPostingServices: Tool = {
  def: {
    name: "list_posting_services",
    title: "Which posting service reaches which network",
    description:
      "Which posting service can post to TikTok, YouTube, X, Reddit or another network: Upload-Post, Outstand and Zernio, " +
      "which one the company chose, what each costs, what people's own accounts cost there, and for each network it " +
      "reaches whether it takes words alone, how many pictures, a video, a first comment, and what it cannot do at the " +
      "moment. Choosing one, and its key, is a person's, on Settings, Connections. Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => {
    const chosen = await chosenService(getDb());
    return answer({
      chosen: chosen ? SERVICES[chosen.id].name : null,
      services: SERVICE_IDS.map((id) => ({
        service: id,
        name: SERVICES[id].name,
        chosen: chosen?.id === id,
        price: SERVICES[id].price,
        own_accounts: SERVICES[id].ownAccounts,
        ...(SERVICES[id].ownApp ? { needs_own_app: SERVICES[id].ownApp } : {}),
        networks: networksOf(id).map((n) => {
          const r = reachOf(id, n)!;
          return { network: n, label: NETWORKS[n].label, words_alone: r.text, pictures_max: r.pictures, video: r.video, first_comment: r.comment, ...(r.gap ? { cannot_now: r.gap } : {}), ...(r.advice ? { note: r.advice } : {}) };
        }),
      })),
      set_on: "Settings, Connections, by a person who can manage the app (no tool carries a key)",
    });
  },
};

const setAccountPlaceTool: Tool = {
  def: {
    name: "set_social_account_place",
    title: "Choose the Pinterest board or subreddit an account posts to",
    description:
      "Choose which Pinterest board an account's pins go to, or which subreddit its Reddit posts go to (u_name for its own " +
      "profile): named once on the account, used by every post to it after. Without place, it lists the account's " +
      "Pinterest boards at the posting service and changes nothing. The company's account, a person who can manage the " +
      "app; your own, you. Empty place clears it.",
    inputSchema: { type: "object", properties: { account_id: ACCOUNT_ID, place: { type: "string", description: "The board's id (from this tool without place) or the subreddit's name; empty to clear it" } }, required: ["account_id"] },
    // It sends nothing; open world only because it reads the account's boards at the service.
    annotations: { ...CHANGE, openWorldHint: true },
  },
  handler: async (ctx, args) => {
    const id = strArg(args.account_id);
    if (args.place === undefined) {
      const listed = await serviceBoards(getDb(), ctx.user, id);
      if (isRefused(listed)) return refuse(listed.error);
      return answer({ boards: listed.boards, next: "set_social_account_place with a board's id as place." });
    }
    const done = await setAccountPlace(getDb(), ctx.user, id, args.place);
    if (isRefused(done)) return refuse(done.error);
    return answer({ account: accountOut(viewOf(done, ctx.user)) });
  },
};

const setAccountSignatureTool: Tool = {
  def: {
    name: "set_account_signature",
    title: "Set what every post to an account ends with",
    description:
      "Set an account's signature: words added after every post to it unless the post leaves it out (create_post's " +
      "leave_out_signature). Empty words remove it. A person's who can manage the app for a company account, the owner's " +
      "for their own, never an assistant's. Posts already scheduled keep what they had. get_social_account shows it.",
    inputSchema: { type: "object", properties: { account_id: ACCOUNT_ID, words: { type: "string", description: "The signature, at most 500 characters; empty to remove it" } }, required: ["account_id", "words"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await setSignature(getDb(), ctx.user, strArg(args.account_id), args.words);
    return isRefused(done) ? refuse(done.error) : answer({ account_id: done.accountId, signature: done.words });
  },
};

const addByHandAccount: Tool = {
  def: {
    name: "add_by_hand_account",
    title: "Add an account you post to by hand",
    description:
      "Add an account posts go to by hand: on a network no route reaches (network other, with network_name such as " +
      "Snapchat) or one the company would rather post to itself. Nothing is ever sent to it: at each post's time its " +
      "person is told, posts it themself and marks it posted on the post's page. The company's, a person who can " +
      "manage the app; your own, you; never an assistant's own account. Returns the account.",
    inputSchema: {
      type: "object",
      properties: {
        network: { type: "string", enum: [...NETWORK_IDS], description: "The network, or other" },
        network_name: { type: "string", description: "With network other: its name, such as Snapchat" },
        handle: { type: "string", description: "The account's name or handle, as people know it" },
        profile_url: { type: "string", description: "Optional: the account's own https page" },
        whose: { type: "string", enum: ["company", "own"], description: "company (the default) or own" },
      },
      required: ["network", "handle"],
    },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const done = await connectByHand(getDb(), ctx.user, { whose: args.whose === "own" ? "own" : "company", network: args.network, networkName: args.network_name, handle: args.handle, profileUrl: args.profile_url });
    if (isRefused(done)) return refuse(done.error);
    return answer({ account: accountOut(viewOf(done.account, ctx.user)) });
  },
};

const findSocialHandles: Tool = {
  def: {
    name: "find_social_handles",
    title: "Find a handle to mention on Bluesky or Mastodon",
    description:
      "Look up people by name or the start of their handle through one Bluesky or Mastodon account you can post from, as " +
      "the composer's Find a handle does: Bluesky's public search, or the account's own Mastodon server. Answers each " +
      "handle to write after @ so the mention links when the post goes (on Mastodon, a bare name is someone on that " +
      "server). Nothing is kept or sent; a practice account looks nothing up.",
    inputSchema: {
      type: "object",
      properties: { account_id: ACCOUNT_ID, query: { type: "string", minLength: 2, maxLength: 64, description: "A name or the start of a handle" } },
      required: ["account_id", "query"],
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  handler: async (ctx, args) => {
    const done = await findHandles(getDb(), ctx.user, strArg(args.account_id), strArg(args.query));
    if ("error" in done) return refuse(done.error);
    return answer({ handles: done.handles.map((h) => ({ mention: `@${h.handle}`, name: h.name })) });
  },
};

export const accountTools: readonly Tool[] = [addByHandAccount, listNetworks, listSocialAccounts, getSocialAccount, checkSocialAccount, disconnectSocialAccount, checkNetworkApp, removeNetworkApp, listServiceAccountsTool, addServiceAccountsTool, listPostingServices, setAccountPlaceTool, setAccountSignatureTool, findSocialHandles];
