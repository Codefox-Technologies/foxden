/** `date -d` in words just-bash's own `date` does not read: "7 days ago", "next monday", "2026-12-22 +3 days". */

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const SHORT = { second: 1_000, sec: 1_000, minute: 60_000, min: 60_000, hour: 3_600_000, day: 86_400_000, week: 604_800_000, fortnight: 1_209_600_000 };
const dayOf = (word) => DAYS.findIndex((d) => word.length >= 3 && d.startsWith(word));

/** In UTC, or null when it holds anything else (the command's own reading then stands). */
export function relativeDate(text, now = new Date()) {
  let at = new Date(now);
  const words = text.toLowerCase().trim().replace(/([+-])\s+(?=\d)/g, "$1").split(/[\s,]+/);
  if (/^\d{4}-\d\d-\d\d(t\S+)?$/.test(words[0]) && words.length > 1) at = new Date(words.shift().toUpperCase());
  if (Number.isNaN(at.getTime())) return null;
  const midnight = () => at.setUTCHours(0, 0, 0, 0);
  const move = (n, unit) => {
    const name = unit.replace(/s$/, "");
    if (SHORT[name]) at = new Date(at.getTime() + n * SHORT[name]);
    else if (name === "month") at.setUTCMonth(at.getUTCMonth() + n);
    else if (name === "year") at.setUTCFullYear(at.getUTCFullYear() + n);
    else return false;
    return true;
  };
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const count = /^([+-]?\d{1,6})([a-z]*)$/.exec(word);
    const clock = /^(\d{1,2}):(\d\d)(?::(\d\d))?$/.exec(word);
    if (word === "now" || word === "today" || word === "utc") continue;
    else if (word === "yesterday") move(-1, "day");
    else if (word === "tomorrow") move(1, "day");
    else if (word === "midnight") midnight();
    else if (clock) at.setUTCHours(Number(clock[1]), Number(clock[2]), Number(clock[3] ?? 0), 0);
    else if (count) {
      const unit = count[2] || words[++i] || "";
      const ago = words[i + 1] === "ago";
      if (!move(Number(count[1]) * (ago ? -1 : 1), unit)) return null;
      if (ago) i++;
    } else {
      const by = word === "next" ? 1 : word === "last" ? -1 : 0;
      const named = by ? words[++i] ?? "" : word;
      if (by && move(by, named)) continue;
      const day = dayOf(named);
      if (day < 0) return null;
      const ahead = (day - at.getUTCDay() + 7) % 7;
      midnight();
      move(by < 0 ? (ahead || 7) - 7 : by > 0 ? ahead || 7 : ahead, "day");
      if (by < 0 && ahead === 0) move(-7, "day");
    }
  }
  return Number.isNaN(at.getTime()) ? null : at;
}
