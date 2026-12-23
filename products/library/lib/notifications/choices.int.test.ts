import { beforeAll, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import type { Viewer } from "@/lib/spaces/access";
import { seedOrg, seedPerson } from "@/lib/test/shell-factories";
import { connOf, inboxOn } from "./inbox";
import { noticeSettingsOf } from "./settings";

/** What a person chooses beside the topics (Admin's page, or the bell of a Library alone), on their own row. */
let ada: Viewer, cal: Viewer;
const inbox = () => inboxOn(getDb());
const chosen = async (who: Viewer) => Object.fromEntries(((await inbox().preferences(connOf(getDb()), who.id)).extras ?? []).map((e) => [e.id, e.value]));

beforeAll(async () => {
  const org = await seedOrg();
  ada = await seedPerson(org);
  cal = await seedPerson(org);
});

it("start as the company set them, and a change is that person's and that choice's alone", async () => {
  expect(await chosen(ada)).toEqual({ waiting: "weekly", "watch-own": "on" });
  await inbox().applyPreferences(connOf(getDb()), ada.id, { email: {}, inbox: {}, extras: { waiting: "off" } });
  expect(await chosen(ada)).toEqual({ waiting: "off", "watch-own": "on" });
  await inbox().applyPreferences(connOf(getDb()), ada.id, { email: {}, inbox: {}, extras: { "watch-own": "off" } });
  expect(await noticeSettingsOf(getDb(), ada)).toMatchObject({ waitingEvery: "off", watchOwn: false });
  expect(await chosen(cal)).toEqual({ waiting: "weekly", "watch-own": "on" });
});
