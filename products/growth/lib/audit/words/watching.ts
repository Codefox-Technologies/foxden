import type { AreaWords } from "@/lib/audit/words";

const fieldWords: Readonly<Record<string, string>> = {
  name: "its name",
  url: "its address",
  selector: "the part it compares",
  every: "how often it is read",
  ignore_texts: "the lines it ignores",
  tell: "who it tells",
  destination_ids: "where it posts",
};

export const watchingWords: AreaWords = {
  "watch.added": ({ meta }) => (meta.part === "selector" ? "started watching a part of a public page" : "started watching a public page"),
  "watch.changed": ({ meta }) => {
    const fields = String(meta.fields ?? "")
      .split(",")
      .filter(Boolean)
      .map((f) => fieldWords[f] ?? f);
    return fields.length ? `changed a watched page: ${fields.join(", ")}` : "changed a watched page";
  },
  "watch.paused": () => "paused a watched page",
  "watch.resumed": () => "resumed a watched page",
  "watch.archived": () => "archived a watched page",
  "watch.removed": () => "removed a watched page and the copies it kept",
  "watch.checked": () => "read a watched page now",
  "watch.changed_detected": ({ meta }) =>
    typeof meta.words === "number" ? `found a watched page changed: ${meta.words === 1 ? "1 word" : `${meta.words} words`}` : "found a watched page changed",
  "watch.failing": () => "stopped reading a watched page: it failed three times in a row, or the site said it is gone",
  "watch.refused": () => "stopped reading a watched page: its site's robots.txt or the site itself refused the watcher",
  "watch.names_company": ({ meta }) => (meta.on ? "named the company to the sites it watches" : "stopped naming the company to the sites it watches"),
  "campaign.send_timing_changed": ({ meta }) =>
    meta.timing === "person_hour" ? `set an email to go at each person's own hour, within ${Number(meta.window)} hours` : "set an email to go all at once",
};
