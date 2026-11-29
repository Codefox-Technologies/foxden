import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The route a server button polls until its job ends. On a real server: a failed backup said only
 * "The server could not finish it.", a switch went on saying "Off" after the server had turned it on, the activity
 * log had no word of how a job ended, and after a move to another domain the page waited for ever.
 */

const mocks = vi.hoisted(() => ({
  getCurrentAdmin: vi.fn(),
  controlJob: vi.fn(),
  forgetControlReads: vi.fn(),
  logEnded: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/session", () => ({ getCurrentAdmin: mocks.getCurrentAdmin }));
vi.mock("@/db/client", () => ({ db: "db" }));
vi.mock("@/components/app-mark", () => ({ appDisplayName: (id: string) => ({ fennec: "Fennec CRM", library: "Vulpes Library" })[id] ?? id }));
vi.mock("@/modules/server-control/log", () => ({ logEnded: mocks.logEnded }));
vi.mock("@/modules/server-control/client", () => {
  class ControlError extends Error {
    constructor(readonly kind: string, message: string) { super(message); }
  }
  return { ControlError, controlJob: mocks.controlJob, forgetControlReads: mocks.forgetControlReads };
});

const { GET } = await import("./route");
const { ControlError } = await import("@/modules/server-control/client");

const ask = async (id: string) => {
  const res = await GET(new Request(`https://admin.example/api/server/jobs/${id}`), { params: Promise.resolve({ id }) });
  return { status: res.status, body: await res.json() };
};
const job = (state: string, result: unknown = null) => ({ id: "4f3a9c", op: "backup-run", state, startedAt: "", finishedAt: null, result });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getCurrentAdmin.mockResolvedValue({ identityId: "idn_owner", role: "owner" });
  mocks.logEnded.mockResolvedValue(undefined);
});

describe("GET /api/server/jobs/[id]", () => {
  it("answers an Owner only, and only for a job id", async () => {
    mocks.getCurrentAdmin.mockResolvedValue({ identityId: "idn_member", role: "member" });
    expect((await ask("4f3a9c")).status).toBe(403);
    mocks.getCurrentAdmin.mockResolvedValue({ identityId: "idn_owner", role: "owner" });
    expect((await ask("../v1/ops")).status).toBe(404);
    expect(mocks.controlJob).not.toHaveBeenCalled();
  });

  it("while a job runs, says so and changes nothing", async () => {
    mocks.controlJob.mockResolvedValue(job("running"));
    expect((await ask("4f3a9c")).body).toEqual({ state: "running", error: null });
    expect(mocks.forgetControlReads).not.toHaveBeenCalled();
    expect(mocks.logEnded).not.toHaveBeenCalled();
  });

  it("says why a job failed in the server's words, logs the ending, and drops what it remembered", async () => {
    mocks.controlJob.mockResolvedValue(job("failed", { ok: false, products: [{ product: "fennec", ok: false, error: "foxden backup: the copy to example-backups failed: the bucket did not answer\n  → foxden backup offsite" }] }));
    const { body } = await ask("4f3a9c");
    expect(body).toEqual({ state: "failed", error: "Fennec CRM: The copy to example-backups failed: the bucket did not answer.", origin: null });
    expect(mocks.logEnded).toHaveBeenCalledWith("db", "4f3a9c", "failed", body.error);
    expect(mocks.forgetControlReads).toHaveBeenCalledTimes(1);
  });

  it("says a failure gave no reason when it gave none, never a bare 'could not finish'", async () => {
    mocks.controlJob.mockResolvedValue(job("failed", { ok: false }));
    expect((await ask("4f3a9c")).body.error).toBe("The server could not finish it, and did not say why.");
  });

  it("ends a finished job with fresh reads, its log entry, and Admin's new address after a move", async () => {
    mocks.controlJob.mockResolvedValue(job("done", { ok: true, changed: true, plan: { domain: "company.com", origins: { management: "https://admin.company.com", fennec: "https://crm.company.com" } } }));
    expect((await ask("4f3a9c")).body).toEqual({ state: "done", error: null, origin: "https://admin.company.com" });
    expect(mocks.logEnded).toHaveBeenCalledWith("db", "4f3a9c", "done", null);
    expect(mocks.forgetControlReads).toHaveBeenCalledTimes(1);
  });

  it("answers a job whose log entry could not be written: the log never makes a job look failed", async () => {
    mocks.controlJob.mockResolvedValue(job("done", { ok: true }));
    mocks.logEnded.mockRejectedValue(new Error("database away"));
    expect((await ask("4f3a9c")).body).toMatchObject({ state: "done", error: null });
  });

  it("waits while the server does not answer, and says the job is lost when the server no longer knows it", async () => {
    mocks.controlJob.mockRejectedValue(new ControlError("unreachable", "The server's control service did not answer."));
    expect((await ask("4f3a9c")).body).toEqual({ state: "waiting", error: null });
    mocks.controlJob.mockRejectedValue(new ControlError("refused", "no such job"));
    expect((await ask("4f3a9c")).body).toEqual({ state: "lost", error: null });
    expect(mocks.logEnded).not.toHaveBeenCalled();
  });
});
