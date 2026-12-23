/**
 * What Admin asks a product, all through `door` (`POST /api/suite/call`). `update` is also an address of its own, for an
 * Admin from before the door, which could not bring this product up to date without it.
 */
import { suiteLinksResponse } from "../apps/links-route.ts";
import { activityPage, type ActivityOptions } from "../contracts/activity.ts";
import { doNotContactAnswer, type DoNotContactRead } from "../contracts/do-not-contact.ts";
import type { AppId } from "../contracts/events.ts";
import { HAND_OVER_ERROR_STATUS, handOverAnswer, holdingsAnswer, type HandOverDeps } from "../contracts/hand-over.ts";
import { mirrorAnswer, mirrorOf, type MirrorRouteOptions, type MirrorUser } from "../contracts/mirror.ts";
import { outsideSharesAnswer, type OutsideSharesOptions } from "../contracts/outside-shares.ts";
import { memberInvitationResponse, type ReceiveMemberInvitation } from "../contracts/provision.ts";
import { todayAnswer, type MarkToday, type ReadToday } from "../contracts/today.ts";
import { answerInboxOp, type AnswerInboxOptions } from "../notifications/inbox-http.ts";
import * as admin from "../suite/admin-messages.ts";
import { answers, refuse, suiteDoor, type SuiteAnswer, type SuiteDoorOptions } from "../suite/door.ts";
import { readUpdatesStatus } from "../updates/status.ts";
import { answerSuiteUpdate, installNewest, restartRunning, sidecarUpdates, type SuiteUpdateDeps } from "../updates/suite-update.ts";
import type { UpdaterEndpoint } from "../updates/updater-client.ts";

type Handler = (request: Request) => Promise<Response>;

export interface ChassisAdminDeps<User extends MirrorUser, Viewer> {
  /** The feed secret while Admin is connected, else null: then nothing here answers Admin. */
  secret: () => string | null | undefined;
  /** The box updater's endpoint for this product; or, for a product that checks for its own updates (Arctic), all of it. */
  updater?: UpdaterEndpoint | (() => SuiteUpdateDeps);
  /** The product's inbox and its connection. */
  inbox?: () => AnswerInboxOptions;
  /** One person's day here, in the products Today asks (`TODAY_PRODUCTS`). */
  today?: ReadToday;
  /** Ticking an item of it off, in the products that let a person (`TODAY_DONE_PRODUCTS`). */
  todayDone?: MarkToday;
  /** Everything `mirrorOf` takes but the app. */
  mirror?: () => Omit<MirrorRouteOptions<User>, "app"> | Promise<Omit<MirrorRouteOptions<User>, "app">>;
  /** The product's own log, a page after a position. */
  activity?: ActivityOptions["read"];
  /** What happens to an invitation Admin sends. */
  members?: ReceiveMemberInvitation;
  /** What a person holds, and passing it on, in the products that answer (`HAND_OVER_PRODUCTS`). */
  handOver?: Omit<HandOverDeps, "app">;
  /** What is open to people outside, and closing it (`OUTSIDE_SHARE_PRODUCTS`). */
  outsideShares?: OutsideSharesOptions;
  /** A part this install does not have now (no invitations in the playground, neither with no database): `not_configured`. */
  without?: (part: "members" | "handOver") => boolean;
  /** Who said no (`DO_NOT_CONTACT_PRODUCTS`). */
  doNotContact?: (limit: number) => Promise<DoNotContactRead>;
  /** What this product answers the other apps through the same door, and the secret it shares with each. */
  peers?: Pick<SuiteDoorOptions, "secretOf" | "answers" | "maxBytes">;
  /** The signed-in person for `/api/suite-links`, or null; a throw reads as signed out. */
  viewer?: (request: Request) => Promise<Viewer | null>;
  /** The apps Admin says that person may open (`accountFace(...)`); a throw or null keeps every row. */
  face?: (viewer: Viewer) => Promise<{ apps?: readonly string[] | null } | null>;
}

export interface ChassisAdminRoutes {
  /** `POST /api/suite/call`. */
  door: Handler;
  /** `GET` and `POST /api/admin/update`. */
  update: Handler;
  /** `GET /api/suite-links`. */
  suiteLinks: Handler;
}

/** What this product answers Admin through its door: a message for each thing it said it has. */
function adminAnswers<User extends MirrorUser, Viewer>(app: AppId, deps: ChassisAdminDeps<User, Viewer>, updates: () => SuiteUpdateDeps): SuiteAnswer[] {
  const { updater, inbox, today, todayDone, mirror, activity, members, handOver, outsideShares, doNotContact } = deps;
  const list: SuiteAnswer[] = [];
  const noPart = () => refuse("not_configured", 404);
  if (mirror) list.push(answers(admin.mirrorRead, async () => mirrorAnswer(mirrorOf({ ...(await mirror()), app }))));
  if (activity) list.push(answers(admin.activityRead, ({ after, limit }) => activityPage({ app, read: activity }, after, limit)));
  if (members) {
    list.push(answers(admin.memberInvite, async (invitation) => {
      if (deps.without?.("members")) return noPart();
      if (invitation.app !== app) return refuse("wrong_app", 403);
      return memberInvitationResponse(await members(invitation));
    }));
  }
  if (inbox) list.push(answers(admin.inboxAsk, (op) => answerInboxOp({ ...op }, inbox())));
  if (today) list.push(answers(admin.todayRead, (ask) => todayAnswer(ask, today, Date.now())));
  if (todayDone) list.push(answers(admin.todayTick, async (tick) => (await todayDone(tick)) ?? refuse("gone", 409)));
  if (handOver) {
    const held = { app, ...handOver };
    list.push(answers(admin.holdingsRead, async ({ person }) => {
      if (deps.without?.("handOver")) return noPart();
      const answer = await holdingsAnswer(held, person);
      return "error" in answer ? refuse(answer.error, HAND_OVER_ERROR_STATUS[answer.error]) : answer;
    }));
    list.push(answers(admin.holdingsMove, async (ask) => {
      if (deps.without?.("handOver")) return noPart();
      const answer = await handOverAnswer(held, ask);
      return "error" in answer ? refuse(answer.error, HAND_OVER_ERROR_STATUS[answer.error]) : answer;
    }));
  }
  if (outsideShares) {
    list.push(answers(admin.outsideSharesRead, () => outsideSharesAnswer({ app, read: outsideShares.read })));
    list.push(answers(admin.outsideShareClose, async (stop) => (stop.app === app ? { v: 1, outcome: await outsideShares.stop(stop) } : refuse("wrong_app", 403))));
  }
  if (doNotContact) list.push(answers(admin.doNotContactRead, () => doNotContactAnswer(app, doNotContact)));
  if (updater) {
    list.push(answers(admin.updateRead, () => readUpdatesStatus(updates().inputs)));
    list.push(answers(admin.updateInstall, () => installNewest(updates())));
    list.push(answers(admin.updateRestart, () => restartRunning(updates())));
  }
  return list;
}

export function chassisAdminRoutes<User extends MirrorUser = MirrorUser, Viewer = never>(
  app: AppId,
  deps: ChassisAdminDeps<User, Viewer>,
): ChassisAdminRoutes {
  const { secret } = deps;
  const updates = () => {
    const { updater } = deps;
    if (!updater) throw new Error("chassisAdminRoutes: this route needs deps.updater");
    return typeof updater === "function" ? updater() : sidecarUpdates(updater);
  };
  return {
    door: suiteDoor({
      app,
      maxBytes: deps.peers?.maxBytes,
      secretOf: (from) => (from === "management" ? secret() : deps.peers?.secretOf(from)),
      answers: [...adminAnswers(app, deps, updates), ...(deps.peers?.answers ?? [])],
    }),
    update: (request) => answerSuiteUpdate(request, { ...updates(), secret: secret() }),
    suiteLinks: async (request) => {
      const viewer = deps.viewer ? await deps.viewer(request).catch(() => null) : null;
      const face = viewer && deps.face ? await deps.face(viewer).catch(() => null) : null;
      return suiteLinksResponse(app, process.env, face?.apps);
    },
  };
}
