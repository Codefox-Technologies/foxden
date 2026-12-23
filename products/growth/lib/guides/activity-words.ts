import type { AreaWords } from "@/lib/audit/words";

/** Never the guide's name, its file's name or anything a visitor typed. */
const number = (n: unknown) => (typeof n === "number" ? ` (file ${n})` : "");

export const guideWords: AreaWords = {
  "guide.created": ({ meta }) => (meta.switched_off ? "made a guide, switched off until a person turns it on" : "made a guide"),
  "guide.updated": ({ meta }) => (meta.fields === "name" ? "renamed a guide" : "changed a guide"),
  "guide.file_set": ({ meta }) => `changed a guide's file${number(meta.number)}`,
  "guide.change_asked": ({ meta }) => (typeof meta.fields === "string" && meta.fields.split(",").includes("file_id") ? `asked to change a guide's file${number(meta.number)}; it waits for a person` : "asked to change what a guide's visitors read; it waits for a person"),
  "guide.change_released": () => "released a change to a guide that a tool asked for",
  "guide.change_sent_back": () => "sent back a change to a guide that a tool asked for, with a reason",
  "guide.turn_on_asked": () => "asked for a guide to be turned on; it waits for a person",
  "guide.turned_on": ({ meta }) => (meta.asked_by ? "turned on a guide a tool asked for" : "turned on a guide"),
  "guide.sent_back": () => "sent back a guide a tool asked to turn on, with a reason",
  "guide.archived": () => "archived a guide",
  "guide.restored": () => "brought back an archived guide",
};
