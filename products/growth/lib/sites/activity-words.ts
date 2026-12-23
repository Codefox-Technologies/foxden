import type { AreaWords } from "@/lib/audit/words";

/** Never the site's name, an address it answers on, or anything a visitor typed. */
export const siteWords: AreaWords = {
  // "On your site" in the words, so one log tells these from Site tracking's ("added a tracked site").
  "site.created": ({ meta }) => (meta.switched_off ? "added a website to On your site, switched off until a person turns it on" : "added a website to On your site"),
  "site.updated": ({ meta }) => (meta.fields === "name" ? "renamed a website" : "changed what a website shows or where it answers"),
  "site.change_asked": ({ meta }) =>
    meta.fields === "popup_on"
      ? "asked for a website's pop-up to be turned on; it waits for a person"
      : meta.fields === "popup"
        ? "asked to change a website's pop-up; it waits for a person"
        : "asked to change what a website shows or where it answers; it waits for a person",
  "site.change_released": ({ meta }) => (meta.fields === "popup_on" ? "turned on a website's pop-up that a tool asked for" : "released a change to a website that a tool asked for"),
  "site.change_sent_back": () => "sent back a change to a website that a tool asked for, with a reason",
  "site.turn_on_asked": () => "asked for a website to be turned on; it waits for a person",
  "site.turned_on": ({ meta }) => (meta.asked_by ? "turned on a website a tool asked for" : "turned on a website"),
  "site.turned_off": () => "switched off a website on On your site",
  "site.sent_back": () => "sent back a website a tool asked to turn on, with a reason",
  "site.archived": () => "archived a website",
  "site.restored": () => "brought back an archived website, switched off",
  "site.popup_changed": () => "changed a website's pop-up",
  "site.popup_turned_on": () => "turned on a website's pop-up",
  "site.popup_turned_off": () => "switched off a website's pop-up",
};
