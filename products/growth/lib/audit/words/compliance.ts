import type { AreaWords } from "@/lib/audit/words";
import { HEAD } from "@/lib/brand/head";

const PRESETS: Readonly<Record<string, string>> = { eu_uk: "EU and UK", de: "Germany", fr: "France", us: "United States", us_ca: "California", ca: "Canada", za: "South Africa", au: "Australia" };
/** For the entries written while there were presets. */
const preset = (id: unknown): string => PRESETS[String(id)] ?? "a";
const n = (v: unknown, one: string, many: string): string => (typeof v === "number" ? `${v} ${v === 1 ? one : many}` : `some ${many}`);
const STOPPED: Readonly<Record<string, string>> = { mail: "mailing", visits: "connecting visits", ads: "ads", listening: "listening" };

export const complianceWords: AreaWords = {
  "compliance.preset_applied": ({ meta }) =>
    `applied the ${preset(meta.preset)} preset: ${n(meta.moved, "switch", "switches")} changed${Number(meta.waiting) ? `, ${n(meta.waiting, "waits", "wait")} on its page` : ""}${Number(meta.left_out) ? `, ${n(meta.left_out, "row", "rows")} left out` : ""}${Number(meta.asked) ? `, ${n(meta.asked, "loosening", "loosenings")} asked for` : ""}`,
  "compliance.preset_undone": ({ meta }) => `undid the ${preset(meta.preset)} preset: ${n(meta.put_back, "switch", "switches")} put back${Number(meta.left) ? `, ${n(meta.left, "changed since and left", "changed since and left")}` : ""}`,
  "compliance.following_stopped": ({ meta }) => `stopped following the ${preset(meta.preset)} preset; nothing changed`,
  "compliance.following_stop_asked": ({ meta }) => `asked to stop following the ${preset(meta.preset)} preset; it waits for a person`,
  "compliance.change_asked": ({ meta }) => `asked to loosen ${n(meta.rows, "switch", "switches")} with the ${preset(meta.preset)} preset; it waits for a person`,
  "compliance.change_released": ({ meta }) =>
    meta.kind === "stop_following" ? `released stopping following the ${preset(meta.preset)} preset, which a tool asked for` : `released a loosening of ${n(meta.rows, "switch", "switches")} a tool asked for`,
  "compliance.change_sent_back": () => "sent back a compliance change a tool asked for, with a reason",
  "compliance.person_exported": ({ meta }) => `exported a person's data (${n(meta.sections, "section", "sections")})`,
  "compliance.person_erased": ({ meta }) =>
    Number(meta.fennec_left)
      ? `erased what the app held about a person (${n(meta.sections, "section", "sections")}); ${n(meta.fennec_left, "contact managed in Fennec stays", "contacts managed in Fennec stay")} until erased there`
      : `erased a person's data (${n(meta.sections, "section", "sections")})`,
  "compliance.person_stopped": ({ meta }) => {
    const said = String(meta.stops ?? "")
      .split(",")
      .map((k) => STOPPED[k] ?? k)
      .filter(Boolean);
    return `stopped ${said.length ? (said.length === 1 ? said[0] : `${said.slice(0, -1).join(", ")} and ${said.at(-1)}`) : "something"} for a person`;
  },
  "compliance.erase_asked": () => `asked to erase a person's data; it waits for a person who can manage ${HEAD.name} to press Erase`,
  "compliance.erase_sent_back": () => "sent back an erase of a person's data a tool asked for, with a reason",
  "compliance.words_copied": () => "copied the privacy words",
};
