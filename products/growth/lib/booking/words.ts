import { DEAD_LINK } from "@/lib/public/dead-link";

export const BOOKING_WORDS = {
  fieldAbout: "A link to one person's booking page in Arctic. Each reader gets their own, so a meeting booked through it is counted here.",
  notLinked: "A booking link needs Arctic, and Arctic is not linked here. Take the booking link out, or have an Owner link Arctic in Foxden Admin, under Server, Products.",
  noPerson: "Choose whose booking page the booking link opens.",
  noPage: (who: string) => `${who} has no booking page in Arctic yet. They make one in Arctic, or choose another person here.`,
  notReached: "Arctic could not be asked whether this booking page exists just now. The link will work once Arctic answers.",
  gone: `${DEAD_LINK.title}. ${DEAD_LINK.body("email")}`,
  goneOnPage: "This booking page is not available. Ask the company for another way to book a time.",
  wait: "The booking page cannot be opened just now. Try the link again in a minute.",
  tooMany: "Too many links were opened from here in the last minute. Wait a minute, then open it again.",
  preview: "This is a preview. In the email each reader gets, this link opens the booking page.",
  booked: "Meetings booked",
  bookedLine: (n: number, through: "this email's booking link" | "this journey's booking links" | "this page's Book a time button") =>
    `${n.toLocaleString("en-GB")} ${n === 1 ? "meeting" : "meetings"} booked through ${through}, as counted in Meetings. A cancelled booking is left out.`,
} as const;
