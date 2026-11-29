import type { CompanyRelatedContact, CompanyRelatedLead } from "./repository";
import { STAGE_KEY } from "@/modules/leads/stage-roles";

// Only read between leads that are not being worked (converted or
// disqualified); the working ones, nurture among them, sort by recency.
const progress: Record<string, number> = {
  [STAGE_KEY.converted]: 6,
  [STAGE_KEY.meeting_held]: 5,
  [STAGE_KEY.meeting_booked]: 4,
  [STAGE_KEY.reached]: 3,
  [STAGE_KEY.attempted]: 2,
  [STAGE_KEY.start]: 1,
  [STAGE_KEY.parked]: 1,
  [STAGE_KEY.disqualified]: 0,
};

function compareLeads(a: CompanyRelatedLead, b: CompanyRelatedLead) {
  const aWorking = a.status !== STAGE_KEY.converted && a.status !== STAGE_KEY.disqualified;
  const bWorking = b.status !== STAGE_KEY.converted && b.status !== STAGE_KEY.disqualified;
  return Number(bWorking) - Number(aWorking)
    || (!aWorking && !bWorking ? (progress[b.status] ?? 0) - (progress[a.status] ?? 0) : 0)
    || b.createdAt.getTime() - a.createdAt.getTime()
    || (a.leadId < b.leadId ? -1 : a.leadId > b.leadId ? 1 : 0);
}

/** Group by identity, choosing the newest working lead; otherwise prefer progress,
 * then recency. Equal dates break by ascending lead ID. View filtering and sorting
 * happen in companyPeopleForView, before paging. */
export function companyPeople(contacts: CompanyRelatedContact[], leads: CompanyRelatedLead[]) {
  const chosen = new Map<string, CompanyRelatedLead>();
  const counts = new Map<string, number>();
  for (const lead of leads) {
    counts.set(lead.contactId, (counts.get(lead.contactId) ?? 0) + 1);
    const current = chosen.get(lead.contactId);
    if (!current || compareLeads(lead, current) < 0) {
      chosen.set(lead.contactId, lead);
    }
  }
  const contactsById = new Map(contacts.map((contact) => [contact.contactId, contact]));
  const people = new Map<string, CompanyRelatedContact>(contactsById);
  for (const lead of chosen.values()) {
    if (!people.has(lead.contactId)) people.set(lead.contactId, lead);
  }
  return [...people.values()].map((person) => {
    const lead = chosen.get(person.contactId);
    return {
      contactId: person.contactId,
      name: person.personName,
      email: person.email,
      jobTitle: person.jobTitle,
      avatarUrl: person.avatarUrl ?? null,
      phone: person.phone ?? null,
      linkedinUrl: person.linkedinUrl ?? null,
      doNotCall: person.doNotCall ?? false,
      isContact: contactsById.has(person.contactId),
      lead: lead ? {
        leadId: lead.leadId,
        status: lead.status,
        ownerName: lead.ownerName,
        createdAt: lead.createdAt,
      } : null,
      otherLeadCount: Math.max(0, (counts.get(person.contactId) ?? 0) - 1),
      createdAt: person.createdAt,
    };
  });
}

/** Filter first. Contacts sort by contact date; Leads by chosen lead date;
 * All puts lead-backed people first, then contact-only people, newest first. */
export function companyPeopleForView(people: ReturnType<typeof companyPeople>, kind?: "leads" | "contacts") {
  return people.filter((person) => kind === "leads" ? person.lead : kind === "contacts" ? person.isContact : true)
    .sort((a, b) => {
      if (kind === "contacts") return b.createdAt.getTime() - a.createdAt.getTime();
      if (a.lead && b.lead) return b.lead.createdAt.getTime() - a.lead.createdAt.getTime();
      if (a.lead) return -1;
      if (b.lead) return 1;
      return b.createdAt.getTime() - a.createdAt.getTime();
    });
}
