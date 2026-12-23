import type { AreaWords } from "@/lib/audit/words";

const MODES: Record<string, string> = { off: "off", count: "counting", remember: "counting and remembering" };
const mode = (m: unknown) => (typeof m === "string" && MODES[m] ? MODES[m] : null);

export const revenueWords: AreaWords = {
  "tracked_site.added": ({ meta }) => (mode(meta.mode) && meta.mode !== "off" ? `added a tracked site, ${mode(meta.mode)}` : "added a tracked site, off for now"),
  "tracked_site.changed": ({ meta }) =>
    typeof meta.fields === "string" && meta.fields.split(",").includes("mode") && mode(meta.mode) ? `changed a tracked site, now ${mode(meta.mode)}` : "changed a tracked site",
  "tracked_site.archived": () => "archived a tracked site; its counts are kept",
  "tracked_site.asked": () => "asked to raise tracking on a site; it waits for a person",
  "tracked_site.released": () => "released a raise of tracking on a site that a tool asked for",
  "tracked_site.sent_back": () => "sent back a raise of tracking on a site that a tool asked for, with a reason",
  "tracking.rules_changed": () => "changed the rules for asking visitors",
  "tracking.rules_asked": () => "asked to change the rules for asking visitors; it waits for a person",
  "tracking.rules_released": () => "released a change to the rules for asking visitors that a tool asked for",
  "tracking.rules_sent_back": () => "sent back a change to the rules for asking visitors that a tool asked for, with a reason",
  "campaign_name.added": () => "added a campaign name",
  "campaign_name.archived": () => "archived a campaign name",
  "channels.changed": ({ meta }) => (typeof meta.rules === "number" ? `changed the channels and their ${meta.rules} rules` : "changed the channels"),
  "results.rules_changed": () => "changed how revenue is credited or who sees it",
  "contact.visits_stopped": () => "recorded a person's request that their visits not be connected to them",
  "cost.added": () => "added a cost",
  "cost.changed": ({ meta }) =>
    meta.count_with_ads === true ? "counted a cost as well as the ad spend read on its days" : meta.count_with_ads === false ? "stopped counting a cost on top of the ad spend read on its days" : "changed a cost",
  "cost.removed": () => "removed a cost",
  "fennec.deals_read_asked": () => "asked for Fennec's deals to be read now",
};
