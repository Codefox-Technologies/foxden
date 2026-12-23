/**
 * A message that mentions anybody is a note, because people mention colleagues, not visitors. Detected on the raw
 * text: conversion rewrites `<@U123>` into a name and would hide it.
 */
const MENTION = /<@[UW][A-Z0-9]{2,}(\|[^>]*)?>|<!(here|channel|everyone)(\|[^>]*)?>|<!subteam\^[A-Z0-9]+(\|[^>]*)?>/;

export function mentionsAnyone(raw: string): boolean {
  return MENTION.test(raw);
}

const EMOJI: Record<string, string> = {
  smile: "😄", smiley: "😃", grin: "😁", laughing: "😆", joy: "😂", sweat_smile: "😅",
  wink: "😉", blush: "😊", slightly_smiling_face: "🙂", upside_down_face: "🙃",
  thinking_face: "🤔", neutral_face: "😐", confused: "😕", disappointed: "😞", cry: "😢", sob: "😭",
  heart: "❤️", broken_heart: "💔", tada: "🎉", sparkles: "✨", fire: "🔥", rocket: "🚀",
  "+1": "👍", thumbsup: "👍", "-1": "👎", thumbsdown: "👎", ok_hand: "👌", clap: "👏", pray: "🙏", wave: "👋",
  eyes: "👀", white_check_mark: "✅", heavy_check_mark: "✔️", x: "❌", warning: "⚠️",
  bulb: "💡", point_right: "👉", hourglass: "⏳", alarm_clock: "⏰",
};

/** Slack escapes exactly these three on the way in, so these three are all that come back out. */
function decodeEntities(text: string): string {
  return text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
}

/**
 * Order matters. Links, mentions and channels are resolved while their angle brackets still mean something; entities
 * are decoded last, so a literal `&lt;` is not re-read as the start of a link.
 * `~strike~` loses its marks, not its words: the chat has no strikethrough, and dropping the text would edit
 * what a person wrote.
 */
export function slackToVisitorText(raw: string): string {
  let text = raw.replaceAll("\r\n", "\n");

  // <url|label> → label (url); <url> → url. A label equal to the URL (Slack does this when it auto-links) would
  // read as "example.com (https://example.com)", so it collapses back to the one URL.
  text = text.replace(/<((?:https?|mailto):[^>|]+)(?:\|([^>]*))?>/g, (_all, url: string, label?: string) => {
    const target = url.startsWith("mailto:") ? url.slice("mailto:".length) : url;
    const shown = label?.trim();
    if (!shown || shown === target || shown === url) return target;
    return `${shown} (${target})`;
  });

  // A channel link carries its name only sometimes; without one the id is all Slack gave us.
  text = text.replace(/<#(C[A-Z0-9]+)(?:\|([^>]*))?>/g, (_all, id: string, name?: string) => (name ? `#${name}` : `#${id}`));

  // Mentions. A message containing one is a note (`mentionsAnyone`), so these are converted for the staff member
  // reading their own note back, never for a visitor.
  text = text.replace(/<@([UW][A-Z0-9]{2,})(?:\|([^>]*))?>/g, (_all, id: string, label?: string) => `@${label || id}`);
  text = text.replace(/<!subteam\^[A-Z0-9]+(?:\|([^>]*))?>/g, (_all, label?: string) => label || "@group");
  text = text.replace(/<!(here|channel|everyone)(?:\|[^>]*)?>/g, (_all, word: string) => `@${word}`);

  // Any other <...> Slack control sequence we do not model: drop the brackets, keep the words.
  text = text.replace(/<!([a-z_]+)(?:\^[^>|]*)?(?:\|([^>]*))?>/g, (_all, word: string, label?: string) => label || word);

  text = text.replace(/\*(?=\S)([^*\n]*\S)\*/g, "**$1**");
  text = text.replace(/~(?=\S)([^~\n]*\S)~/g, "$1");

  // Shortcodes we have a character for. An unknown one keeps its colons rather than being stripped: a visitor
  // reading `:shipit:` can at least tell something was meant, where a blank reads as a mistake.
  text = text.replace(/:([a-z0-9_+-]{1,64}):/g, (all, name: string) => EMOJI[name] ?? all);

  return decodeEntities(text).trim();
}
