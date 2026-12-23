import type { AreaWords } from "@/lib/audit/words";

/** Only ids, counts and switches reach these words: never an address. */

const events = (n: unknown): string => (typeof n === "number" ? (n === 1 ? "1 event" : `${n.toLocaleString("en-GB")} events`) : "some events");

export const outgoingEventsWords: AreaWords = {
  "destination.events_changed": ({ meta }) => {
    const parts = [typeof meta.added === "number" && meta.added > 0 ? `added ${events(meta.added)}` : null, typeof meta.removed === "number" && meta.removed > 0 ? `took off ${events(meta.removed)}` : null].filter(Boolean);
    return `${parts.length ? parts.join(" and ") : "changed the events"} for a destination, which now takes ${events(meta.chosen)}${meta.with_email === true ? ", with email addresses" : ""}`;
  },
  "destination.events_stopped": ({ meta }) => `stopped ${events(meta.stopped)} posting to a destination`,
  "destination.carries_email_changed": ({ meta }) =>
    meta.on === true ? "turned email addresses on for a destination's events" : "turned email addresses off for a destination's events, and took them out of the posts still waiting",
  "destination.event_cap_changed": ({ meta }) =>
    typeof meta.cap === "number" ? `set a destination's limit to ${meta.cap.toLocaleString("en-GB")} events a day` : "changed a destination's daily limit",
  "destination.events_capped": ({ meta }) =>
    typeof meta.cap === "number" ? `found that a destination reached its limit of ${meta.cap.toLocaleString("en-GB")} events today, and sent no more of today's` : "found that a destination reached its daily limit",
};
