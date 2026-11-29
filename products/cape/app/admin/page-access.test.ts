import { beforeEach, describe, expect, it, vi } from "vitest";
const { readUser, admin } = vi.hoisted(() => ({ readUser: vi.fn(), admin: { setupUrl: null as string | null } }));
vi.mock("@/lib/auth/require-page-user", () => ({ requirePageUser: readUser }));
// The Users page asks whether Codefox Admin manages people (PEOPLE_MANAGED_BY); this test has no environment to read.
vi.mock("@/lib/config/env", () => ({ peopleAdminUrl: () => null }));
// The Updates page asks for Codefox Admin's setup page; not connected unless a test says so.
vi.mock("@/lib/config/org", () => ({ serverSetupUrl: () => admin.setupUrl }));
vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw new Error(`redirect:${path}`); }, usePathname: () => "/admin" }));
import Admin from "./page";
import Numbers from "./numbers/page";
import Queue from "./queue/page";
import Hours from "./hours/page";
import Users from "./users/page";
import Recording from "./recording/page";
import AccessLog from "./access-log/page";
import Transfers from "./transfers/page";
import DoNotCall from "./do-not-call/page";
import Calling from "./calling/page";
import Ai from "./ai/page";
import Updates from "./updates/page";
import Campaigns from "./campaigns/page";
import OutcomeSets from "./outcome-sets/page";
import Team from "../lead/page";
// The shapes `requirePageUser` actually returns: the stored `users` row, whose
// role is the suite's `admin | member` with the lead capability beside it (DI B1).
const ADMIN = { role: "admin", teamLead: false }, LEAD = { role: "member", teamLead: true }, AGENT = { role: "member", teamLead: false };
describe("page role boundaries", () => {
  beforeEach(() => { readUser.mockReset(); admin.setupUrl = null; });
  for (const [name, page] of Object.entries({ Admin, Numbers, Queue, Hours, Users, Recording, AccessLog, Transfers, DoNotCall, Calling, Ai, Updates, Campaigns, OutcomeSets })) {
    it(`${name} rejects agents and leads even when requested directly`, async () => {
      for (const user of [AGENT, LEAD]) { readUser.mockResolvedValue(user); await expect(page()).rejects.toThrow("redirect:/console"); }
    });
    it(`${name} renders for a manager`, async () => { readUser.mockResolvedValue(ADMIN); await expect(page()).resolves.toBeTruthy(); });
  }
  it("Updates sends a manager to Codefox Admin while Admin is connected, and everyone else to the console", async () => {
    admin.setupUrl = "https://admin.example.test/setup";
    readUser.mockResolvedValue(ADMIN); await expect(Updates()).rejects.toThrow("redirect:https://admin.example.test/setup");
    for (const user of [AGENT, LEAD]) { readUser.mockResolvedValue(user); await expect(Updates()).rejects.toThrow("redirect:/console"); }
  });
  it("Team renders for leads and managers but refuses agents", async () => {
    for (const user of [LEAD, ADMIN]) { readUser.mockResolvedValue(user); await expect(Team()).resolves.toBeTruthy(); }
    readUser.mockResolvedValue(AGENT); await expect(Team()).rejects.toThrow("redirect:/console");
  });
});
