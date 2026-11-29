// The toast queue's rules — time, replacement, pausing — and the error →
// sentence mapping every product's failed action goes through. The store is
// React-free on purpose, so Node runs it directly (type stripping).
import { test, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import {
  TOAST_LIMIT,
  dismissToast,
  errorMessage,
  getToasts,
  isOffline,
  isRedirect,
  isStaleBuild,
  pauseToasts,
  reloadForStaleBuild,
  resetToasts,
  resumeToasts,
  subscribeToasts,
  toast,
  toastError,
  withLeaving,
} from "../react/toast-store.ts";

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  resetToasts();
});

test("a toast leaves on its own clock; errors stay longer", () => {
  toast("Saved");
  toast("Could not save", { tone: "error" });
  mock.timers.tick(5_000);
  assert.deepEqual(getToasts().map((t) => t.message), ["Could not save"]);
  mock.timers.tick(2_000);
  assert.equal(getToasts().length, 0);
});

test("the same id rewrites the toast in place and restarts its clock", () => {
  toast("Placing for Ada", { id: "placing" });
  mock.timers.tick(4_000);
  toast("Placing for Ben", { id: "placing" });
  assert.deepEqual(getToasts().map((t) => t.message), ["Placing for Ben"]);
  mock.timers.tick(4_000);
  assert.equal(getToasts().length, 1);
  mock.timers.tick(1_000);
  assert.equal(getToasts().length, 0);
});

test("pausing freezes every clock with the time it had left", () => {
  toast("Hello");
  mock.timers.tick(3_000);
  pauseToasts();
  mock.timers.tick(60_000);
  assert.equal(getToasts().length, 1);
  resumeToasts();
  mock.timers.tick(1_999);
  assert.equal(getToasts().length, 1);
  mock.timers.tick(1);
  assert.equal(getToasts().length, 0);
});

test("Infinity keeps a toast until it is dismissed, and listeners hear both", () => {
  let heard = 0;
  const off = subscribeToasts(() => heard++);
  const id = toast("Sticky", { duration: Infinity });
  mock.timers.tick(600_000);
  assert.equal(getToasts().length, 1);
  dismissToast(id);
  assert.equal(getToasts().length, 0);
  assert.equal(heard, 2);
  off();
});

test("a toast with an action keeps no clock, unless the caller gives it one", () => {
  // Measured: an Undo toast left after five seconds, out of reach by keyboard.
  toast("Conversation resolved", { tone: "success", action: { label: "Undo", onClick() {} } });
  toast("Stage moved", { action: { label: "Undo", onClick() {} }, duration: 10_000 });
  mock.timers.tick(60_000);
  assert.deepEqual(getToasts().map((t) => t.message), ["Conversation resolved"]);
  assert.equal(getToasts()[0].duration, Infinity);
});

test("an action pushed off the drawn stack leaves, since nobody can press it there", () => {
  toast("Archived Lumenworks", { id: "undo", action: { label: "Undo", onClick() {} } });
  toast("Kept for ever", { duration: Infinity });
  for (let i = 2; i < TOAST_LIMIT; i++) toast(`Saved ${i}`);
  assert.deepEqual(getToasts().map((t) => t.id).includes("undo"), true, "still on the stack of four");
  toast("Saved again");
  assert.equal(getToasts().some((t) => t.id === "undo"), false);
  assert.equal(getToasts().some((t) => t.message === "Kept for ever"), true, "a plain sticky toast waits out of sight");
});

test("toastError names the action and humanises the reason", () => {
  toastError("Could not publish", Object.assign(new Error("Forbidden"), { status: 403 }));
  const [t] = getToasts();
  assert.equal(t.tone, "error");
  assert.equal(t.message, "Could not publish");
  assert.equal(t.description, "You do not have access to that.");
});

test("errorMessage: a server's own sentence passes, reason phrases do not", () => {
  assert.equal(errorMessage(Object.assign(new Error("That email is already invited"), { status: 409 })), "That email is already invited");
  assert.equal(errorMessage(Object.assign(new Error("Conflict"), { status: 409 })), "Someone changed this while you had it open. Reload and try again.");
  assert.equal(errorMessage({ status: 502, message: "" }), "The server had a problem handling that. Try again in a moment.");
  assert.equal(errorMessage("Plain words"), "Plain words");
  assert.equal(errorMessage(undefined), "Something went wrong.");
});

test("offline is told apart from a refusal", () => {
  assert.equal(isOffline(new TypeError("Failed to fetch")), true);
  assert.equal(isOffline({ status: 0 }), true);
  assert.equal(isOffline({ status: 500 }), false);
  assert.match(errorMessage(new TypeError("Failed to fetch")), /connection/);
});

test("a toast that leaves the queue stays drawn, in place, marked leaving", () => {
  const a = { id: "a", message: "A", tone: "info", duration: 5000 };
  const b = { id: "b", message: "B", tone: "info", duration: 5000 };
  const c = { id: "c", message: "C", tone: "info", duration: 5000 };
  let drawn = withLeaving([], [a, b]);
  assert.deepEqual(drawn.map((d) => [d.item.id, d.leaving]), [["a", false], ["b", false]]);
  drawn = withLeaving(drawn, [b, c]);
  assert.deepEqual(drawn.map((d) => [d.item.id, d.leaving]), [["a", true], ["b", false], ["c", false]]);
  // Re-posted under the same id while leaving: it comes back where it was.
  const a2 = { ...a, message: "A again" };
  drawn = withLeaving(drawn, [b, c, a2]);
  assert.deepEqual(drawn.map((d) => [d.item.id, d.leaving]), [["a", false], ["b", false], ["c", false]]);
  assert.equal(drawn[0].item.message, "A again");
});

test("isRedirect: a server action's redirect is a navigation, not a failure", () => {
  assert.equal(isRedirect(Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;push;/documents/doc_1;303;" })), true);
  assert.equal(isRedirect(new Error("NEXT_REDIRECT")), false);
  assert.equal(isRedirect(Object.assign(new Error("Boom"), { digest: "3141592" })), false);
  assert.equal(isRedirect(null), false);
});

test('a server action that threw in a production build reads as a server problem, not the digest sentence', () => {
  const thrown = Object.assign(new Error('An error occurred in the Server Components render. The specific message is omitted in production builds to avoid leaking sensitive details.'), { digest: '3518934811' });
  assert.equal(errorMessage(thrown), "The server had a problem handling that. Try again in a moment.");
});

// Bastian: a Disqualify on a tab left open across a deploy answered with Next's raw
// "Server Action ... was not found on the server". A stale build reloads, once, instead.
test("a stale build reloads once a minute instead of reporting a failure", () => {
  const stale = Object.assign(new Error('Server Action "60c8" was not found on the server.'), { name: "UnrecognizedActionError" });
  assert.equal(isStaleBuild(stale), true);
  assert.equal(isStaleBuild(new Error("boom")), false);
  assert.equal(errorMessage(stale), "This page is out of date after an update. Reload it and try again.");

  const stored = new Map();
  let reloads = 0;
  globalThis.window = {
    sessionStorage: { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v) },
    location: { reload: () => { reloads += 1; } },
  };
  try {
    assert.equal(reloadForStaleBuild(new Error("boom")), false);
    assert.equal(toastError("Could not disqualify", stale), "");
    assert.equal(reloads, 1);
    assert.equal(getToasts().length, 0);
    // Again within the minute: no loop, the failure is said in words.
    assert.equal(reloadForStaleBuild(stale), false);
    toastError("Could not disqualify", stale);
    assert.equal(reloads, 1);
    assert.equal(getToasts()[0].description, "This page is out of date after an update. Reload it and try again.");
    mock.timers.tick(61_000);
    assert.equal(reloadForStaleBuild(stale), true);
    assert.equal(reloads, 2);
  } finally {
    delete globalThis.window;
  }
});
