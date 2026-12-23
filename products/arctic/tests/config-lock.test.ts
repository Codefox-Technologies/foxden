import { expect, it } from "vitest";
import { configLockIssue } from "@/lib/app-config-core";

const connected = { CODEFOX_AUTH_ORIGIN: "https://admin.example.com", CODEFOX_AUTH_FEED_SECRET: "feed" };

it("says where a setting the server decides is changed: in Admin while connected, else by command", () => {
  expect(configLockIssue("RESEND_API_KEY", connected)).toBe("Email is set on the server, not here. Change it in Foxden Admin, under Connections.");
  expect(configLockIssue("RESEND_API_KEY", {})).toContain("foxden config edit --product recall");
});
