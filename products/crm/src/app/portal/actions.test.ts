import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A partner's Forgot your password on a server with no mail provider. It said "a link is on its way" and minted a
 * reset token that nothing could carry (soft-launch test): now the page says to ask their contact, and
 * the action mints nothing. With mail on, the reset still runs after the answer.
 */

vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
const after = vi.hoisted(() => vi.fn());
vi.mock("next/server", () => ({ after }));
const mail = vi.hoisted(() => ({ on: false }));
vi.mock("@/config/env", () => ({ features: { email: () => mail.on } }));
vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/modules/portal/auth", () => ({ MIN_PORTAL_PASSWORD_LENGTH: 12, changePartnerPassword: vi.fn(), loginPartner: vi.fn() }));
vi.mock("@/modules/portal/invite", () => ({ consumePortalInvite: vi.fn(), requestPortalPasswordReset: vi.fn() }));
vi.mock("@/modules/portal/mail", () => ({ portalMailContext: vi.fn(), portalSetPasswordLink: vi.fn(), sendPortalMail: vi.fn() }));
vi.mock("@/lib/portal-session", () => ({}));

import { portalForgotPasswordAction } from "./actions";

const ask = () => {
  const form = new FormData();
  form.set("email", "partner@acme.test");
  return portalForgotPasswordAction({}, form);
};

describe("portalForgotPasswordAction", () => {
  beforeEach(() => after.mockClear());

  it("mints no reset token when the server sends no mail", async () => {
    mail.on = false;
    expect(await ask()).toEqual({ sent: true });
    expect(after).not.toHaveBeenCalled();
  });

  it("starts the reset after answering when mail is on", async () => {
    mail.on = true;
    expect(await ask()).toEqual({ sent: true });
    expect(after).toHaveBeenCalledTimes(1);
  });
});
