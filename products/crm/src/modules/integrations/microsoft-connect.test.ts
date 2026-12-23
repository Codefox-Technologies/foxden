import { afterEach, expect, it, vi } from "vitest";

/** The callback admits only a directory the server names, so Fennec offers the connection only where one is named. */
const read = async (tenants: string) => {
  vi.resetModules();
  vi.stubEnv("DATABASE_URL", "postgres://nobody@localhost:5432/none");
  vi.stubEnv("APP_SECRET", "fennec-test-secret-0123456789abcdef-012345");
  vi.stubEnv("MICROSOFT_PROVIDER", "microsoft");
  vi.stubEnv("ENTRA_CLIENT_ID", "11111111-2222-3333-4444-555555555555");
  vi.stubEnv("ENTRA_CLIENT_SECRET", "fennec-entra-secret-0123456789abcdef");
  vi.stubEnv("ENTRA_ALLOWED_TENANTS", tenants);
  const { features } = await import("@/config/env");
  const { mailboxConnectUrl } = await import("./panels");
  return { reads: features.microsoft(), offers: features.microsoftConnect(), url: mailboxConnectUrl("microsoft", "usr_ada") };
};
afterEach(() => vi.unstubAllEnvs());

it("offers Connect Microsoft where the server names a tenant", async () => {
  expect(await read("aaaaaaaa-2222-3333-4444-555555555555")).toMatchObject({ reads: true, offers: true, url: { ok: true } });
});

it("offers nothing with no tenant named, and goes on reading mailboxes connected before", async () => {
  expect(await read("")).toMatchObject({ reads: true, offers: false, url: { ok: false } });
});
