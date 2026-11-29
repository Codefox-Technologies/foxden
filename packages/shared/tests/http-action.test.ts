import { describe, expect, it, vi } from "vitest";
import { actionError, isDriverError, isForeignKeyViolation, isUniqueViolation, violatedConstraint } from "../src/http/action.ts";

describe("actionError", () => {
  it("passes a service's deliberate refusal through to the person", () => {
    const err = new Error("Assign an owner before creating an opportunity in the Pulse handoff stage");
    expect(actionError(err, "Could not create").error).toBe(err.message);
  });

  it("hides a postgres server error behind the fallback", () => {
    const err = Object.assign(new Error('duplicate key value violates unique constraint "contacts_normalized_email_uq"'), {
      name: "PostgresError",
      code: "23505",
      severity: "ERROR",
    });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(actionError(err, "Update failed").error).toBe("Update failed");
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("hides a connection failure, which names the host and port", () => {
    // postgres.js builds these as `write ECONNREFUSED db:5432` with code === errno.
    const err = Object.assign(new Error("write ECONNREFUSED 10.0.0.4:5432"), {
      code: "ECONNREFUSED",
      errno: "ECONNREFUSED",
      address: "10.0.0.4",
      port: 5432,
    });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(actionError(err, "Save failed").error).toBe("Save failed");
    spy.mockRestore();
  });

  it("recognises a SQLSTATE even when the name has been lost", () => {
    const err = Object.assign(new Error('null value in column "owner_id" violates not-null constraint'), {
      code: "23502",
      severity: "ERROR",
    });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(actionError(err, "Save failed").error).toBe("Save failed");
    spy.mockRestore();
  });

  it("does not mistake a service error that happens to carry a code", () => {
    // A five-character `code` alone is not enough — no severity, no address.
    const err = Object.assign(new Error("Stage does not belong to the pipeline"), { code: "STAGE" });
    expect(actionError(err, "Move failed").error).toBe("Stage does not belong to the pipeline");
  });

  it("falls back for a thrown non-Error and for an empty message", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(actionError("boom", "Failed").error).toBe("Failed");
    expect(actionError(new Error(""), "Failed").error).toBe("Failed");
    spy.mockRestore();
  });
});

/**
 * The shapes below are transcribed from a probe run against this repo's own
 * drizzle-orm 0.44.7 and a real Postgres 17, not from the documentation:
 *
 *   RAW postgres.js : { ctor: "PostgresError",     name: "PostgresError", code: "23505", constraint_name: "probe_v_uq" }
 *   VIA drizzle     : { ctor: "DrizzleQueryError", name: "Error", cause: <the PostgresError> }
 *   VIA transaction : same as VIA drizzle
 *
 * The wrapped one is what every server action in this app actually catches,
 * and it is the case the previous tests did not have.
 */

const pgError = (over: Record<string, unknown> = {}) =>
  Object.assign(new Error("duplicate key value violates unique constraint"), {
    name: "PostgresError",
    code: "23505",
    severity: "ERROR",
    constraint_name: "contacts_normalized_email_uq",
    ...over,
  });

/** What drizzle hands the catch block: the SQL in the message, the driver on `.cause`. */
const wrapped = (cause: unknown) =>
  Object.assign(new Error("Failed query: INSERT INTO contacts (email) VALUES ($1)\nparams: a@b.com"), {
    name: "Error",
    cause,
  });

describe("driver errors through drizzle's wrapper", () => {
  it("recognises the raw driver error", () => {
    expect(isDriverError(pgError())).toBe(true);
  });

  it("recognises it through the wrapper — the case that actually reaches an action", () => {
    expect(isDriverError(wrapped(pgError()))).toBe(true);
  });

  it("does not leak the SQL and its parameters to the page", () => {
    // The regression this file exists for. Before the cause-walk, `isDriverError`
    // said false and `actionError` returned `err.message` verbatim — so the red
    // text under the field read "Failed query: INSERT INTO contacts … params:
    // a@b.com".
    const { error } = actionError(wrapped(pgError()), "Could not save that contact.");
    expect(error).toBe("Could not save that contact.");
    expect(error).not.toMatch(/Failed query|params:|INSERT INTO/);
  });

  it("still shows a service's own refusal", () => {
    // The whole reason this is not a blanket fallback: these sentences are
    // written for the person reading them.
    const { error } = actionError(
      new Error("Assign an owner before creating an opportunity in the Pulse handoff stage"),
      "Could not save.",
    );
    expect(error).toMatch(/Assign an owner/);
  });

  it("finds a 23505 and the index it names, wrapped or not", () => {
    expect(isUniqueViolation(pgError())).toBe(true);
    expect(isUniqueViolation(wrapped(pgError()))).toBe(true);
    expect(violatedConstraint(wrapped(pgError()))).toBe("contacts_normalized_email_uq");
    expect(violatedConstraint(wrapped(pgError({ constraint_name: "contacts_normalized_phone_uq" }))))
      .toBe("contacts_normalized_phone_uq");
  });

  it("does not call a non-unique driver error a unique violation", () => {
    expect(isDriverError(wrapped(pgError({ code: "23503" })))).toBe(true);
    expect(isUniqueViolation(wrapped(pgError({ code: "23503" })))).toBe(false);
    expect(violatedConstraint(new Error("plain"))).toBeNull();
  });

  it("finds a 23503 wrapped by drizzle, and calls neither violation the other", () => {
    // A hand-written `code === "23503"` check on the thrown error misses the wrapped one: drizzle puts the driver on `.cause`.
    expect(isForeignKeyViolation(pgError({ code: "23503" }))).toBe(true);
    expect(isForeignKeyViolation(wrapped(pgError({ code: "23503" })))).toBe(true);
    expect(isForeignKeyViolation(wrapped(wrapped(pgError({ code: "23503" }))))).toBe(true);
    expect(isForeignKeyViolation(wrapped(pgError()))).toBe(false);
    expect(isForeignKeyViolation(Object.assign(new Error("plain"), { code: "23503" }))).toBe(false);
  });

  it("recognises a connection failure, wrapped or not", () => {
    const conn = Object.assign(new Error("connect ECONNREFUSED"), {
      code: "ECONNREFUSED",
      errno: "ECONNREFUSED",
      address: "127.0.0.1",
    });
    expect(isDriverError(conn)).toBe(true);
    expect(isDriverError(wrapped(conn))).toBe(true);
  });

  it("terminates on a cyclic cause chain", () => {
    // `cause` is attacker-adjacent only in the sense that it is arbitrary object
    // graph; a cycle must not spin the request thread.
    const a = new Error("a") as Error & { cause?: unknown };
    const b = new Error("b") as Error & { cause?: unknown };
    a.cause = b;
    b.cause = a;
    expect(isDriverError(a)).toBe(false);
  });

  it("gives the fallback for a non-Error throw", () => {
    expect(actionError("just a string", "Could not save.").error).toBe("Could not save.");
    expect(actionError(null, "Could not save.").error).toBe("Could not save.");
  });
});
