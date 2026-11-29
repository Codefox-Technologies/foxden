"use server";

import { WHO_CAN_OPEN } from "@/components/spaces/access-words";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { isSpaceRight } from "@codefox/shared/access";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { SESSION_COOKIE } from "@/lib/auth/cookies";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { centralDirectoryConfig, env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { rewriteLinksTo } from "@/lib/links/rename";
import { setFavourite } from "@/lib/pages/personal";
import { classificationWords, classifyPage, isAudience } from "@/lib/pages/classification";
import { createPage, movePage, renamePage, restorePage, restorePages, setPageKey, trashPage, trashPages, type MoveTarget } from "@/lib/pages/write";
import { bulkState, eachOf, type BulkState } from "@/lib/bulk";
import { assertPeopleAddedHere, assertPeopleLocal } from "@/lib/people/from-admin";
import { addPerson, changeOwnPassword, createPasswordLink, renameSelf, setActive, setRole } from "@/lib/people/people";
import { addAgent } from "@/lib/people/agents";
import { getSpace, type Viewer } from "@/lib/spaces/access";
import { pinSpace } from "@/lib/spaces/pins";
import { answerAccessRequest, askForSpaceAccess } from "@/lib/spaces/access-request";
import { duplicatePage } from "@/lib/templates/copy";
import { startSpace } from "@/lib/templates/starting";
import { addMemberByEmail, createSpace, NotInOrganisationError, renameSpace, setAiWritesDirectly, setGraphColour, setMemberRight, setSpaceVisibility } from "@/lib/spaces/write";
import { resolveClash, type ResolveChoice } from "@/lib/write/clash";
import { rotateWebhookSecret, setMirror } from "@/lib/mirror/config";
import { setSpaceQuota } from "@/lib/files/quota";

/**
 * Every server action the shell's screens call. Each one asks for its person itself (an action is an
 * endpoint, whatever page drew the form), and the functions it calls check the person's right in the
 * space themselves. A refusal written for a person reaches the form; a database error does not
 * (`actionError`).
 */

const text = (form: FormData, key: string) => String(form.get(key) ?? "");

async function run(fn: (viewer: Viewer, user: User) => Promise<string | void>, fallback: string): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const notice = await fn(viewerOf(user), user);
    revalidatePath("/", "layout");
    return notice ? { ok: true, notice } : { ok: true };
  } catch (err) {
    return actionError(err, fallback);
  }
}

export async function createSpaceAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let slug: string;
  try {
    const user = await requireActionUser();
    let id: string;
    // A type's key (`type`), or the older `kind` the dialog still posts; `mirrored` is an admin's switch beside it (0043).
    ({ id, slug } = await createSpace(getDb(), viewerOf(user), {
      name: text(form, "name"),
      type: text(form, "type") || undefined,
      kind: text(form, "kind") || undefined,
      mirrored: text(form, "mirrored") === "1",
      visibility: text(form, "visibility"),
      linkedRecordId: text(form, "linkedRecordId") || null,
      fennecCompanyId: text(form, "fennecCompanyId"),
    }));
    // Its type's starting template (0062); a refusal leaves the space as it is, and its pages say so (empty).
    await startSpace(id, { viewer: viewerOf(user) });
    // Where its type's sidebar section shows only some of its spaces (a cap), the new one is pinned for its maker, so
    // what they just made is in their sidebar when they arrive. Unpinning it is theirs, like any pin.
    const made = await getSpace(getDb(), viewerOf(user), { id });
    if (made?.type?.railCap != null) await pinSpace(getDb(), viewerOf(user), id, true);
  } catch (err) {
    return actionError(err, "Could not make the space.");
  }
  revalidatePath("/", "layout");
  redirect(`/s/${slug}?made=1`);
}

/** "Ask to edit" on a space the person reads but cannot edit: its managers are told in their inbox. */
export async function askForSpaceAccessAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const { told } = await askForSpaceAccess(getDb(), { ...viewerOf(user), name: user.name }, text(form, "spaceId"));
    return { ok: true, notice: told ? "Asked. The people managing this space will see it in their inbox." : "You asked today already. The people managing this space have it in their inbox." };
  } catch (err) {
    return actionError(err, "Could not ask for access.");
  }
}

export async function createPageAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let id: string;
  try {
    const user = await requireActionUser();
    ({ id } = await createPage(getDb(), viewerOf(user), {
      spaceId: text(form, "spaceId"),
      parentId: text(form, "parentId") || null,
      title: text(form, "title"),
      folder: text(form, "folder") === "1",
      artifact: text(form, "artifact") === "1",
    }));
  } catch (err) {
    return actionError(err, text(form, "folder") === "1" ? "Could not make the folder." : text(form, "artifact") === "1" ? "Could not make the interactive page." : "Could not make the page.");
  }
  revalidatePath("/", "layout");
  // `made`: the page opens with the focus where its work continues (PageHead), its title already typed.
  redirect(`/p/${id}?made=1`);
}

/** A rename, then its links rewritten where the person can edit (§7.3); the old title stays an alias for the rest. */
export async function renamePageAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return run(async (viewer) => {
    const pageId = text(form, "pageId");
    await renamePage(getDb(), viewer, pageId, text(form, "title"));
    const { rewritten } = await rewriteLinksTo(getDb(), viewer, pageId);
    if (rewritten) return `Renamed. Links in ${rewritten} ${rewritten === 1 ? "page" : "pages"} now use the new title.`;
  }, "Could not rename the page.");
}

/** "Not written yet": a page made with the title an unresolved link names, at the top of the space it names (§7.3). */
export async function createLinkedPageAction(spaceId: string, title: string): Promise<ActionState> {
  let id: string;
  try {
    const user = await requireActionUser();
    ({ id } = await createPage(getDb(), viewerOf(user), { spaceId, title }));
  } catch (err) {
    return actionError(err, "Could not make the page.");
  }
  revalidatePath("/", "layout");
  redirect(`/p/${id}`);
}

/**
 * Duplicate, in a page's "More actions": the page and the pages inside it copied to sit beside it (lib/templates/copy.ts
 * `duplicatePage`, which re-checks that the person reads the page and may add pages to its space). The copy opens with
 * its title ready to type over.
 */
export async function duplicatePageAction(pageId: string): Promise<ActionState> {
  let id: string;
  try {
    const user = await requireActionUser();
    const copied = await duplicatePage(viewerOf(user), { pageId });
    if (!copied.ok) return { error: copied.message };
    id = copied.pageId;
  } catch (err) {
    return actionError(err, "Could not duplicate the page.");
  }
  revalidatePath("/", "layout");
  redirect(`/p/${id}?new=1`);
}

/** The tree's drag and its keyboard moves: a place among siblings, within the page's own space. */
export async function movePageAction(pageId: string, target: MoveTarget): Promise<ActionState> {
  return run((viewer) => movePage(getDb(), viewer, pageId, target), "Could not move the page.");
}

/** The page's Move dialog: under another page, or the space's top level, at the end. */
export async function moveUnderAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return run(async (viewer) => {
    await movePage(getDb(), viewer, text(form, "pageId"), { parentId: text(form, "parentId") || null });
    return "Moved.";
  }, "Could not move the page.");
}

/**
 * Pages put inside another page of their own space, or at its top level, each landing last there: the row menu's Move,
 * the bulk bar's "Move within this space" and an empty folder's "Add existing pages". Each page gets the move the
 * tree's drag makes, with every check it makes; one refused leaves the rest to go.
 */
export async function movePagesUnderAction(pageIds: string[], parentId: string | null): Promise<BulkState> {
  try {
    const user = await requireActionUser();
    const viewer = viewerOf(user);
    const outcome = await eachOf(pageIds, (id) => movePage(getDb(), viewer, id, { parentId: parentId || null }));
    revalidatePath("/", "layout");
    return bulkState(outcome, "Could not move the page.");
  } catch (err) {
    return actionError(err, "Could not move the pages.");
  }
}

export async function trashPageAction(pageId: string): Promise<ActionState> {
  return run((viewer) => trashPage(getDb(), viewer, pageId), "Could not move the page to the trash.");
}

export async function restorePageAction(pageId: string): Promise<ActionState> {
  return run(async (viewer) => {
    const { keysLeftOff } = await restorePage(getDb(), viewer, pageId);
    return keysLeftOff.length ? keysLeftOffNotice(keysLeftOff) : undefined;
  }, "Could not restore the page.");
}

/** What a restore says when a page came back without its key (0047): a live page took it while it was in the trash. */
function keysLeftOffNotice(left: Array<{ title: string; key: string }>): string {
  const one = left.length === 1 ? left[0]! : null;
  return one
    ? `It is back without its fixed name “${one.key}”: another page in this space has had it since. An app or agent saving by that name writes to that page.`
    : `It is back, and ${left.length} pages came back without their fixed names (${left.map((l) => `“${l.key}”`).join(", ")}): other pages in this space have them now.`;
}

/** Page info's key (0047), its fixed name on screen: set, changed or, left blank, taken off. */
export async function setPageKeyAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return run(async (viewer) => {
    const key = await setPageKey(getDb(), viewer, text(form, "pageId"), text(form, "key"));
    return key ? `Its fixed name is “${key}”.` : "It has no fixed name now.";
  }, "Could not change the fixed name.");
}

/** Page info's marks (0059): internal, for clients or not marked, and confidential, by one of the page's editors. */
export async function setPageClassificationAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return run(async (viewer) => {
    const said = text(form, "audience");
    if (said && !isAudience(said)) throw new Error("Choose who the page is for.");
    const audience = isAudience(said) ? said : null;
    const { classification, changed } = await classifyPage(getDb(), { viewer, kind: "person" }, text(form, "pageId"), { audience, confidential: form.get("confidential") === "on" }, "screen");
    if (!changed) return "It was marked so already.";
    const words = classificationWords(classification);
    return words ? `Marked ${words.toLowerCase()}.` : "It is not marked now.";
  }, "Could not change how the page is marked.");
}

/** A list's picked pages to the trash (its bulk bar), each with `trashPage`'s own check; Undo is `restorePagesAction`. */
export async function trashPagesAction(pageIds: string[]): Promise<BulkState> {
  try {
    const user = await requireActionUser();
    const outcome = await trashPages(getDb(), viewerOf(user), pageIds);
    revalidatePath("/", "layout");
    return bulkState(outcome, "Could not move the page to the trash.");
  } catch (err) {
    return actionError(err, "Could not move the pages to the trash.");
  }
}

export async function restorePagesAction(pageIds: string[]): Promise<BulkState> {
  try {
    const user = await requireActionUser();
    const outcome = await restorePages(getDb(), viewerOf(user), pageIds);
    revalidatePath("/", "layout");
    return { ...bulkState(outcome, "Could not restore the page."), ...(outcome.keysLeftOff.length ? { notice: keysLeftOffNotice(outcome.keysLeftOff) } : {}) };
  } catch (err) {
    return actionError(err, "Could not restore the pages.");
  }
}

export async function setFavouriteAction(pageId: string, on: boolean): Promise<ActionState> {
  return run(async (viewer) => void (await setFavourite(getDb(), viewer, pageId, on)), "Could not change your favourites.");
}

export async function addMemberAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return run(async (viewer, user) => {
    try {
      await addMemberByEmail(getDb(), viewer, text(form, "spaceId"), text(form, "email"), text(form, "right"), { mirrorReadersChosen: form.get("mirrorReadersChosen") === "on" });
    } catch (err) {
      // A space takes only people already in the organisation: say where they are added, for whoever is asking (G7).
      if (err instanceof NotInOrganisationError) throw new Error(`${err.message} ${notInOrganisationNext(user.role === "admin")}`);
      throw err;
    }
    return "Added.";
  }, "Could not add them.");
}

/** What a manager does about an address nobody here has: check it, or bring the person into the organisation first. */
function notInOrganisationNext(admin: boolean): string {
  if (!admin) return "Check the address, or ask a manager to add them to the organisation, then add them here.";
  return centralDirectoryConfig()
    ? "Check the address, or invite them in the organisation's directory (Settings, People links to it), then add them here."
    : "Check the address, or add them in Settings, People, then add them here.";
}

/** A request to edit a space, answered by one of its managers from Waiting for you or the space's People tab. */
export async function answerAccessRequestAction(spaceId: string, userId: string, answer: "give" | "decline"): Promise<ActionState> {
  return run(async (viewer) => {
    const { name, space } = await answerAccessRequest(getDb(), viewer, spaceId, userId, answer === "give" ? "give" : "decline");
    return answer === "give" ? `${name} can edit ${space} now.` : `Turned down. ${name} can still read ${space}.`;
  }, "Could not answer the request.");
}

/** A member's right changed, or (`right` = "remove") their row taken away. */
export async function setMemberRightAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const raw = text(form, "right");
  const next = raw === "remove" ? null : raw;
  return run(async (viewer) => {
    if (next !== null && !isSpaceRight(next)) throw new Error("Choose what they can do in the space.");
    await setMemberRight(getDb(), viewer, text(form, "spaceId"), text(form, "userId"), next, { mirrorReadersChosen: form.get("mirrorReadersChosen") === "on" });
    return next === null ? "Removed from the space." : "Saved.";
  }, "Could not change their access.");
}

/** A space's new name, from its settings: its managers', and its address stays as it was. */
export async function renameSpaceAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return run(async (viewer) => {
    const { name } = await renameSpace(getDb(), viewer, text(form, "spaceId"), text(form, "name"));
    return `It is called ${name} now.`;
  }, "Could not rename the space.");
}

export async function setVisibilityAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return run(async (viewer) => {
    const visibility = text(form, "visibility");
    await setSpaceVisibility(getDb(), viewer, text(form, "spaceId"), visibility, { mirrorReadersChosen: form.get("mirrorReadersChosen") === "on" });
    return visibility in WHO_CAN_OPEN ? `Saved. ${WHO_CAN_OPEN[visibility as keyof typeof WHO_CAN_OPEN]}` : "Saved.";
  }, "Could not change who can see the space.");
}

/** A mirrored space's mirror (§5.7): what it follows, its credential, and the admin's explicit choice of readers. */
export async function setMirrorAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return run(async (viewer) => {
    await setMirror(getDb(), viewer, text(form, "spaceId"), {
      repository: text(form, "repository"),
      branch: text(form, "branch"),
      paths: text(form, "paths"),
      credential: text(form, "credential"),
      removeCredential: form.get("removeCredential") === "on",
      readersChosen: form.get("readersChosen") === "on",
    });
    return "Saved. It copies from git in a moment.";
  }, "Could not save what it follows in git.");
}

/** A space's own upload quota (§15.4), an admin's: MB, 0 for none, blank for the install's default. */
export async function setSpaceQuotaAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return run(async (viewer) => {
    const raw = text(form, "quotaMb").trim();
    if (raw && !/^\d+$/.test(raw)) throw new Error("A quota is a whole number of MB, 0 for none, or blank for this instance's default.");
    await setSpaceQuota(getDb(), viewer, text(form, "spaceId"), raw ? Number(raw) : null);
    return "Saved.";
  }, "Could not set the quota.");
}

/** A mirror's new webhook secret (§5.7): the old one stops working at once, until GitHub is given this one. */
export async function rotateWebhookSecretAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return run(async (viewer) => {
    await rotateWebhookSecret(getDb(), viewer, text(form, "spaceId"));
    return "A new secret is set. Paste it into the webhook's settings in GitHub: deliveries signed with the old one are refused.";
  }, "Could not make a new secret.");
}

export async function setGraphColourAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return run(async (viewer) => {
    const chosen = text(form, "colour");
    await setGraphColour(getDb(), viewer, text(form, "spaceId"), chosen === "kind" ? null : Number(chosen));
    return "Saved.";
  }, "Could not change the colour.");
}

export async function setAiWritesAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return run(async (viewer) => {
    const on = form.get("on") === "on";
    await setAiWritesDirectly(getDb(), viewer, text(form, "spaceId"), on);
    return on ? "Saved. AI edits save at once here." : "Saved. AI edits here wait as suggestions.";
  }, "Could not change the setting.");
}

/** The link an admin hands a person, shown once. */
export type LinkState = ActionState<{ link?: string }>;

const linkFor = (token: string) => `${env().BASE_URL.replace(/\/+$/, "")}/password/${token}`;

export async function addPersonAction(_prev: LinkState, form: FormData): Promise<LinkState> {
  try {
    const user = await requireActionUser();
    // While Foxden Admin manages people (PEOPLE_MANAGED_BY=admin), this and the four people actions below refuse with its sentence.
    assertPeopleAddedHere();
    const { token } = await addPerson(getDb(), viewerOf(user), { email: text(form, "email"), name: text(form, "name"), role: text(form, "role") });
    revalidatePath("/settings");
    return { ok: true, notice: "Added. Send them this link to set their password; it works once, for 72 hours.", link: linkFor(token) };
  } catch (err) {
    return actionError(err, "Could not add them.");
  }
}

export type AgentState = ActionState;

/** An agent identity made here (lib/people/agents.ts); only while people are Library's own. */
export async function addAgentAction(_prev: AgentState, form: FormData): Promise<AgentState> {
  try {
    const user = await requireActionUser();
    assertPeopleAddedHere();
    const made = await addAgent(getDb(), viewerOf(user), { name: text(form, "name") });
    revalidatePath("/settings");
    // What an agent is for here on its own, and how it does more (owner's call).
    return { ok: true, notice: `${made.name} is added, with a personal space you manage beside it. Choose it on Brain, as who the brain's work acts as or for the daily report. To work in pages itself, it connects through Foxden Admin.` };
  } catch (err) {
    return actionError(err, "Could not add the agent.");
  }
}

export async function passwordLinkAction(_prev: LinkState, form: FormData): Promise<LinkState> {
  try {
    const user = await requireActionUser();
    assertPeopleLocal();
    const token = await createPasswordLink(getDb(), viewerOf(user), text(form, "userId"));
    return { ok: true, notice: "Send them this link; it works once, for 72 hours, and their older links no longer work.", link: linkFor(token) };
  } catch (err) {
    return actionError(err, "Could not make a link.");
  }
}

export async function setRoleAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return run(async (viewer) => {
    assertPeopleLocal();
    await setRole(getDb(), viewer, text(form, "userId"), text(form, "role"));
    return "Saved.";
  }, "Could not change their level.");
}

/**
 * Deactivates a person (signed out everywhere) or reactivates them. Deactivating yourself ends this session too, so
 * nothing is redrawn: `self` tells the row to take the browser to sign-in, which says the account is switched off.
 */
export async function setActiveAction(_prev: ActionState, form: FormData): Promise<ActionState<{ self?: boolean }>> {
  const active = text(form, "active") === "true";
  const userId = text(form, "userId");
  try {
    const user = await requireActionUser();
    assertPeopleLocal();
    await setActive(getDb(), viewerOf(user), userId, active);
    if (!active && userId === user.id) return { ok: true, self: true };
    revalidatePath("/", "layout");
    return { ok: true, notice: active ? "Reactivated. They can sign in again." : "Deactivated, and signed out everywhere." };
  } catch (err) {
    return actionError(err, "Could not change their account.");
  }
}

export async function renameSelfAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return run(async (_viewer, user) => {
    await renameSelf(getDb(), user, text(form, "name"));
    return "Saved.";
  }, "Could not save your name.");
}

export async function changePasswordAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return run(async (_viewer, user) => {
    // This browser stays signed in; every other one signed in as you is signed out.
    await changeOwnPassword(getDb(), user, text(form, "current"), text(form, "next"), (await cookies()).get(SESSION_COOKIE)?.value);
    return "Your password is changed. Anywhere else you were signed in, you are signed out.";
  }, "Could not change your password.");
}

/**
 * One clash on a live page resolved (§6.6): the live side kept, the incoming side taken, or text of
 * the person's own. `resolveClash` decides the right (edit, in the page's space) and answers a page
 * they cannot read as a missing clash; the page hears of it through the collab service, so this
 * revalidates nothing.
 */
export async function resolveClashAction(clashId: string, choice: ResolveChoice): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const valid = choice === "live" || choice === "incoming" || (typeof choice === "object" && choice !== null && typeof choice.markdown === "string");
    if (typeof clashId !== "string" || !valid) throw new Error("Choose how to resolve the clash.");
    const result = await resolveClash({ actor: { id: user.id, kind: user.kind }, organisationId: user.organisationId, clashId, choice });
    return result.ok ? { ok: true } : { ok: false, error: result.message };
  } catch (err) {
    return actionError(err, "Could not resolve the clash.");
  }
}
