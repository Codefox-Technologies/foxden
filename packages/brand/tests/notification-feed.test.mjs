import { test } from "node:test";
import assert from "node:assert/strict";
import { opensOnLead } from "../react/notification-feed.ts";

const lead = { id: "here", label: "Sales", match: (n) => n.app === "fennec" };
const row = (app, readAt = null) => ({ id: `${app}-${readAt}`, app, createdAt: "2026-01-01T10:00:00Z", readAt });
const READ = "2026-01-02T10:00:00Z";

test("the bell opens on a tab that shows something its badge counts", () => {
  assert.equal(opensOnLead([row("fennec"), row("arctic")], lead), true);
  assert.equal(opensOnLead([row("arctic")], lead), false);
  assert.equal(opensOnLead([row("fennec", READ), row("arctic")], lead), false);
  // No badge: the product's own tab.
  assert.equal(opensOnLead([row("fennec", READ), row("arctic", READ)], lead), true);
  assert.equal(opensOnLead([], lead), true);
});
