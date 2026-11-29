/**
 * Every mail Library sends, read the way a spam filter and a careful reader would (`lintEmail`,
 * @codefox/shared/email/lint). A new mail is added to this list with the change that introduces it.
 */
import { lintReport } from "@codefox/shared/email/lint";
import { describe, expect, it } from "vitest";
import { alertMail, codeMail, digestMail, gateLetInMail, noticeMail, roomAnswerMail, roomInviteMail, shareMail, testMail, type Mail } from "./email";

const base = "https://library.example.test";
const to = "willem@apex.example";
const organisation = "Acme Studio";

const mails: Record<string, Mail & { optOut?: boolean }> = {
  share: shareMail({ to, sharer: "Ada Lovelace", title: "The proposal", organisation, link: `${base}/s/tok`, expires: "1 Dec 2026" }),
  roomInvite: roomInviteMail({ to, inviter: "Ada Lovelace", room: "Apex Rigging: the proposal", organisation, link: `${base}/r/tok`, verify: true, expires: "1 Dec 2026", welcome: "Hello Willem,\nhere is what we discussed.", contents: "5 items; 2 open after you accept the NDA", replyTo: "rooms@acme.example" }),
  gateLetIn: gateLetInMail({ to, approver: "Ada Lovelace", room: "Apex Rigging: the proposal", organisation }),
  roomAnswer: roomAnswerMail({ to, author: "Ada Lovelace", room: "Apex Rigging: the proposal", organisation, question: "What does week one look like?", answer: "Workshops on the Monday, a plan by the Friday.", replyTo: "rooms@acme.example" }),
  code: codeMail({ to, code: "482913", title: "The proposal", organisation, minutes: 10 }),
  test: testMail({ to, organisation }),
  notice: { ...noticeMail({ to, title: "Ada mentioned you in The proposal", body: "Can you check section 2?", link: `${base}/p/1`, organisation, settings: `${base}/settings#settings-notifications` }), optOut: true },
  digest: {
    ...digestMail({ to, organisation, groups: [{ name: "Team", entries: [{ title: "The proposal was edited", body: "By Ada Lovelace", link: `${base}/p/1` }] }], total: 3, inbox: `${base}/inbox`, settings: `${base}/settings#settings-notifications`, schedule: { digest: "weekdays", digestHour: 8, timeZone: "Europe/London" } }),
    optOut: true,
  },
  roomAnswerOpen: roomAnswerMail({ to, author: "Ada Lovelace", room: "Apex Rigging: the proposal", organisation, question: "What does week one look like?", answer: "Workshops on the Monday.", replyTo: null, link: `${base}/r/join` }),
  alert: alertMail({ to, title: "Willem Steyn asked a question in Apex Rigging: the proposal", body: "Can you start in November?", link: `${base}/rooms/1/activity`, organisation }),
};

describe("every Library mail passes the deliverability lint", () => {
  for (const [name, mail] of Object.entries(mails)) {
    it(name, () => {
      expect(lintReport(mail)).toEqual([]);
    });
  }

  it("the text part says what the HTML says", () => {
    expect(mails.digest!.text).toContain("- The proposal was edited\n  By Ada Lovelace\n  https://library.example.test/p/1");
    expect(mails.roomAnswer!.text).toContain("> What does week one look like?");
    expect(mails.code!.text).toContain("482913");
  });

  // Someone in by the room's link has no invitation to find the room again from: the answer leads back to it.
  it("an answer to someone in by the room's link carries the room's link; a named person's does not repeat theirs", () => {
    expect(mails.roomAnswerOpen!.text).toContain(`${base}/r/join`);
    expect(mails.roomAnswer!.text).not.toContain("/r/");
  });

  // An alert about invitations leads to the room's People, so its button does not promise the activity.
  it("an alert's button says where its link goes", () => {
    expect(mails.alert!.text).toContain("See the room's activity");
    const people = alertMail({ to, title: "Invitations are on their way", body: null, link: `${base}/rooms/1#people`, organisation });
    expect(people.text).toContain("Open the room");
    expect(people.text).not.toContain("activity");
  });
});
