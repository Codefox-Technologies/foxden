import { beforeEach, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => new Map<string, string>());
const open = vi.hoisted(() => vi.fn(async (_db: unknown, _provider: string) => true));
const google = vi.hoisted(() => vi.fn());
const entra = vi.hoisted(() => vi.fn());

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
  }),
}));
vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/lib/app-url", () => ({ appUrl: (path: string) => new URL(path, "https://admin.example.com") }));
vi.mock("@/config/env", () => ({
  env: () => ({ APP_ORIGIN: "https://admin.example.com" }),
  googleOidcConfig: () => ({ clientId: "google", clientSecret: "x", redirectUri: "https://admin.example.com/api/auth/google/callback" }),
  entraConfig: () => ({ clientId: "entra", clientSecret: "x", redirectUri: "https://admin.example.com/api/auth/entra/callback", allowedTenants: [] }),
}));
vi.mock("@/modules/signin/doors", () => ({ providerOpen: open }));
vi.mock("@/lib/photo-import", () => ({ PHOTO_SCOPES: [], finishPhotoImport: vi.fn() }));
vi.mock("@/lib/sso-callback", () => ({ finishSsoSignIn: vi.fn() }));
vi.mock("@codefox/shared/auth/oidc.ts", async (original) => ({ ...(await original<object>()), exchangeGoogleCode: google }));
vi.mock("@codefox/shared/auth/entra.ts", async (original) => ({ ...(await original<object>()), exchangeEntraCode: entra }));

import { GET } from "@/app/api/auth/[provider]/[step]/route";
import { OAUTH_COOKIE } from "@/lib/oauth-cookie";

const get = (provider: string, step: string, query = "") =>
  GET(new Request(`https://admin.example.com/api/auth/${provider}/${step}${query}`), { params: Promise.resolve({ provider, step }) });
const refused = (res: Response) => new URL(res.headers.get("location")!).searchParams.get("error");
const stateOf = (res: Response) => new URL(res.headers.get("location")!).searchParams.get("state");

beforeEach(() => {
  jar.clear();
  vi.clearAllMocks();
});

describe("signing in with Google or Microsoft", () => {
  it.each(["google", "entra"])("a provider the Owner switched off can be neither started nor finished: %s", async (provider) => {
    const state = stateOf(await get(provider, "start"));
    open.mockResolvedValue(false);
    expect(refused(await get(provider, "start"))).toBe("not_configured");
    expect(refused(await get(provider, "callback", `?state=${state}&code=c`))).toBe("not_configured");
    expect(google).not.toHaveBeenCalled();
    expect(entra).not.toHaveBeenCalled();
    open.mockResolvedValue(true);
  });

  it.each([["google", google], ["entra", entra]])("the state is good for one callback only: %s", async (provider, exchange) => {
    exchange.mockResolvedValue({ ok: false, failure: "code_rejected", detail: "test" });
    const state = stateOf(await get(provider, "start"));
    expect(refused(await get(provider, "callback", `?state=${state}&code=c`))).toBe("code_rejected");
    expect(jar.has(OAUTH_COOKIE)).toBe(false);
    expect(refused(await get(provider, "callback", `?state=${state}&code=c`))).toBe("state_mismatch");
    expect(exchange).toHaveBeenCalledTimes(1);
  });

  it("a sign-in started at Google cannot be finished at Microsoft", async () => {
    const state = stateOf(await get("google", "start"));
    expect(refused(await get("entra", "callback", `?state=${state}&code=c`))).toBe("state_mismatch");
    expect(entra).not.toHaveBeenCalled();
  });

  it("no other provider or step answers", async () => {
    expect((await get("okta", "start")).status).toBe(404);
    expect((await get("google", "elsewhere")).status).toBe(404);
  });
});
