import { beforeAll, describe, expect, it } from "vitest";
import { noticeEmailCopy, noticeUnsubscribeUrl, verifyNoticeUnsubscribeToken } from "./email";

beforeAll(() => {
  process.env.DATABASE_URL = "postgres://test:test@localhost:5432/test";
  process.env.APP_SECRET ??= "x".repeat(40);
  process.env.APP_ORIGIN = "https://crm.example.com";
});

describe("a notice email's way out", () => {
  it("names one person and one topic, and nothing else verifies", () => {
    const url = new URL(noticeUnsubscribeUrl("usr_1", "tasks"));
    expect(url.pathname).toBe("/api/notifications/unsubscribe");
    const token = url.searchParams.get("t")!;
    expect(verifyNoticeUnsubscribeToken(token)).toEqual({ userId: "usr_1", topic: "tasks" });
    // Another topic, another person, or a token cut short does not.
    expect(verifyNoticeUnsubscribeToken(token.replace(".tasks.", ".deals."))).toBeNull();
    expect(verifyNoticeUnsubscribeToken(token.replace("usr_1", "usr_2"))).toBeNull();
    expect(verifyNoticeUnsubscribeToken(token.split(".").slice(0, 2).join("."))).toBeNull();
  });

  it("is in the footer of the mail when the job names its topic", () => {
    const stop = noticeUnsubscribeUrl("usr_1", "tasks");
    const mail = noticeEmailCopy({ title: "Task due within the hour", body: "Call Ada", href: "/tasks" }, "https://crm.example.com", stop);
    expect(mail.text).toContain(stop);
    expect(mail.html).toContain(stop.replace(/&/g, "&amp;"));
    expect(noticeEmailCopy({ title: "t", body: null, href: null }).text).not.toContain("/api/notifications/unsubscribe");
  });
});
