import { HEAD } from "@/lib/brand/head";
import { DEAD_LINK } from "@/lib/public/dead-link";

/**
 * Tracking's words. Opens are always "opened, at least": a mail app that loads every image opens an email nobody
 * read, and one that blocks images hides a reader. So an open is never the headline, and "did not open" is never
 * said: only "no recorded open".
 */

export const TRACKING_REFUSE = {
  manage: `Only a person who can manage ${HEAD.name} can turn tracking on or off, or change how long opens and clicks are kept.`,
  keep: "Keep opens and clicks for a whole number of months, from 1 to 120.",
  untilDeletedByTool: "While what assistants ask waits for a person, a tool cannot keep opens and clicks until deleted: a person chooses it on Settings, Sending.",
  longerByTool: "While what assistants ask waits for a person, a tool cannot keep opens and clicks longer: a person chooses it on Settings, Sending.",
  onByTool: "While what assistants ask waits for a person, a tool cannot turn tracking of opens and clicks on: a person turns it on on Settings, Sending.",
  opensOnByTool: "While what assistants ask waits for a person, a tool cannot turn on counting opens: a person does it on Settings, Sending.",
} as const;

export const COUNT_OPENS_COPY = {
  label: "Count opens",
  on: "On: each tracked email carries a one-pixel image that counts an open.",
  off: "Off: tracked emails carry no open image; their clicks are still counted.",
  notCounted: "Opens are not counted: this email went without the open image, by Settings, Sending's Count opens.",
} as const;

export const TRACKING_COPY = {
  label: "Track opens and clicks",
  on: "On: each email's links go through this server, which counts a click and sends the reader on, and each email carries a one-pixel image that counts an open.",
  off: "Off: new emails carry their links as written and no image. Emails already sent keep what they were sent with.",
  providerReports: `The mail service's own opened and clicked reports are ignored, so nothing is counted twice: delivered, bounced and marked as spam come from it, opens and clicks from ${HEAD.name}.`,
  opensCaveat: "Opens are counted at least: some mail apps load every image without a person reading (Apple Mail does), and some block images, so an open is a weak signal. Clicks lead.",
  automatic: "A click within a minute of the email going out is most likely a mail scanner checking the link, not a person: it is counted, and shown apart.",
  keep: (months: number | null) =>
    months === null
      ? "Opens and clicks are kept until deleted: when each person opened or clicked, and which links. Set a number of months to have them removed each day after that long; an email's totals stay either way."
      : `Opens and clicks are kept for ${months === 1 ? "1 month" : `${months} months`}, then removed each day: when each person opened or clicked, and which links. How many there were stays, so an email's totals stay.`,
  keptFor: (months: number | null) => (months === null ? "Until deleted" : months === 1 ? "1 month" : `${months} months`),
} as const;

export const SENT_WITH = {
  tracked: "Sent with opens and clicks tracked.",
  untracked: "Sent with tracking off: its links went as written and it carried no open image, so there are no opens or clicks to show.",
  untrackedDetail: "Its links went as written and it carried no open image, so there are no opens or clicks to show. Delivered, bounced and marked as spam come from the mail service's own reports, as for every email.",
} as const;

export const OPENED_AT_LEAST = "Opened, at least";

export const LINK_GONE = { title: DEAD_LINK.title, description: DEAD_LINK.body("email") } as const;
