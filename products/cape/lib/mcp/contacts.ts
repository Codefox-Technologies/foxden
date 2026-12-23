import * as create from "@/app/api/contacts/route";
import * as search from "@/app/api/contacts/search/route";
import * as lookup from "@/app/api/contacts/lookup/route";
import * as one from "@/app/api/contacts/[id]/route";
import * as change from "@/app/api/contacts/[id]/[action]/route";
import { createInput, lookupInput, searchInput, updateInput } from "@/lib/contacts/input";
import { CUSTOMERS } from "@/lib/place-names";
import { DESTROY, READ, WRITE, id, tool } from "./define";

const contact = { id: { arg: "contactId", describe: id("contact (ctc_…)", "list_contacts or find_contacts_by_number") } };

/** Contacts (0105): saved people and their numbers, as the Contacts pages show them. */
export const contactTools = [
  tool({ name: "list_contacts", outside: true, title: "List contacts", screen: "/contacts", route: search, method: "POST", path: "/api/contacts/search", hints: READ, body: searchInput,
    description: "The centre's saved contacts, 50 a page by name: each one's numbers, client and the last call with them you may open; search by name, company or number with query. Also lists the centre's clients (a new contact belongs to one)." }),
  tool({ name: "get_contact", outside: true, title: "Get a contact", screen: "/contacts", route: one, method: "GET", path: "/api/contacts/[id]", params: contact, hints: READ,
    description: `One contact: name, company, email, notes, numbers, who added it and who ${CUSTOMERS} has on its number. The calls with this person: get_caller_history.` }),
  tool({ name: "find_contacts_by_number", outside: true, title: "Find contacts by number", screen: "/contacts", route: lookup, method: "POST", path: "/api/contacts/lookup", hints: READ, body: lookupInput,
    description: "Who each of up to 200 phone numbers is saved as: the contact's id, name and company, or null for a number nobody saved." }),
  tool({ name: "create_contact", title: "Add a contact", screen: "/contacts", route: create, method: "POST", path: "/api/contacts", hints: WRITE, body: createInput,
    description: "Save a person with one or more numbers. Refused when a number is already saved for someone else on the same client (the answer names who)." }),
  tool({ name: "update_contact", title: "Change a contact", screen: "/contacts", route: one, method: "PATCH", path: "/api/contacts/[id]", params: contact, hints: WRITE, body: updateInput,
    description: "Change a contact's name, company, email, notes or numbers; send only what changes. `numbers` replaces the whole list." }),
  tool({ name: "archive_contact", title: "Archive a contact", screen: "/contacts", route: change, method: "POST", path: "/api/contacts/[id]/archive", at: { action: "archive" }, params: contact, hints: DESTROY,
    confirm: "contactId",
    description: "Take a contact off the list and out of number lookups. Its calls stay, and its numbers can then be saved on another contact." }),
  tool({ name: "restore_contact", title: "Restore a contact", screen: "/contacts", route: change, method: "POST", path: "/api/contacts/[id]/restore", at: { action: "restore" }, params: contact, hints: WRITE,
    description: "Put an archived contact back on the list, with its name on its numbers again (list_contacts with archived true finds them). Refused when one of its numbers was saved on another contact meanwhile; the answer names who." }),
];
