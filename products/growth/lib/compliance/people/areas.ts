import { analyticsPerson } from "@/lib/analytics/person";
import { deliveryPerson } from "@/lib/delivery/person";
import { feedbackPerson } from "@/lib/feedback/person";
import { guidesPerson } from "@/lib/guides/person";
import { journeysPerson } from "@/lib/journeys/person";
import { languagesPerson } from "@/lib/languages/person";
import { listeningPerson } from "@/lib/listening/person";
import { outreachPerson } from "@/lib/outbound/person";
import { paidPerson } from "@/lib/paid/person";
import { reportsPerson } from "@/lib/reports/person";
import { revenuePerson } from "@/lib/revenue/person";
import { scoringPerson } from "@/lib/scoring/person";
import { studioPerson } from "@/lib/studio/person";
import type { PersonData } from "../types";
import { corePerson } from "./core";

/**
 * Every area that holds something about a person, in the order a person's page reads them. An area that starts to
 * hold people's data adds its row here.
 */
export const AREA_PERSON = {
  core: { name: "Contacts, consent and email", person: corePerson },
  delivery: { name: "Bounces", person: deliveryPerson },
  journeys: { name: "Journeys", person: journeysPerson },
  revenue: { name: "Website visits", person: revenuePerson },
  paid: { name: "Ads", person: paidPerson },
  blog: { name: "Guides", person: guidesPerson },
  feedback: { name: "Answers, reviews and quotes", person: feedbackPerson },
  studio: { name: "Studio", person: studioPerson },
  listening: { name: "Listening", person: listeningPerson },
  scoring: { name: "Scoring", person: scoringPerson },
  outbound: { name: "Outreach", person: outreachPerson },
  analytics: { name: "Results", person: analyticsPerson },
  languages: { name: "Languages", person: languagesPerson },
  reports: { name: "Reports", person: reportsPerson },
} satisfies Record<string, { name: string; person: PersonData }>;

export type PersonArea = keyof typeof AREA_PERSON;
