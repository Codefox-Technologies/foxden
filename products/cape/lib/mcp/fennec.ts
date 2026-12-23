import * as fennec from "@/app/api/admin/fennec/route";
import * as link from "@/app/api/admin/fennec/[clientId]/route";
import * as test from "@/app/api/admin/fennec/[clientId]/test/route";
import * as offer from "@/app/api/admin/fennec/contacts/route";
import * as resend from "@/app/api/admin/fennec/deliveries/[deliveryId]/resend/route";
import { linkPut } from "@/lib/fennec/admin";
import { CUSTOMERS, PHONE } from "@/lib/place-names";
import { READ, SET, WRITE, id, tool } from "./define";

const clientId = { clientId: { arg: "clientId", describe: id("client", "get_fennec_link") } };

/** Settings → Recording and AI: the link that sends each call to the Fennec CRM, and what was sent. */
export const fennecTools = [
  tool({ name: "get_fennec_link", title: `Link to ${CUSTOMERS}`, screen: "/admin/recording", route: fennec, method: "GET", path: "/api/admin/fennec", hints: READ,
    description: `Whether this server holds the secret of the link to ${CUSTOMERS}, each client's switch, organisation in ${CUSTOMERS} and last test, and the last 100 deliveries with their state.` }),
  tool({ name: "set_fennec_link", title: `Switch a client's link to ${CUSTOMERS}`, screen: "/admin/recording", route: link, method: "PUT", path: "/api/admin/fennec/[clientId]", params: clientId,
    body: linkPut, hints: { ...SET, openWorld: true }, description: `Switch one client's link to ${CUSTOMERS} on or off and name its organisation there. On, its calls are sent to ${CUSTOMERS}. Kept in the Activity log.` }),
  tool({ name: "test_fennec_link", title: `Test the link to ${CUSTOMERS}`, screen: "/admin/recording", route: test, method: "POST", path: "/api/admin/fennec/[clientId]/test", params: clientId,
    hints: { ...WRITE, openWorld: true, idempotent: true }, description: `Test connection: a signed lookup in ${CUSTOMERS} of a number nobody has. It reaches ${CUSTOMERS}. Kept in the Activity log.` }),
  tool({ name: "resend_fennec_delivery", title: "Send a delivery again", screen: "/admin/recording", route: resend, method: "POST", path: "/api/admin/fennec/deliveries/[deliveryId]/resend",
    params: { deliveryId: { arg: "deliveryId", describe: id("delivery", "get_fennec_link") } }, hints: { ...WRITE, openWorld: true },
    description: `Send a dead delivery to ${CUSTOMERS} again, with fresh attempts (Send again). Refused unless it is dead, or once ${PHONE} deleted the call's data. Kept in the Activity log.` }),
  tool({ name: "offer_contacts_to_fennec", title: `Offer saved contacts to ${CUSTOMERS}`, screen: "/admin/recording", route: offer, method: "POST", path: "/api/admin/fennec/contacts",
    hints: { ...WRITE, openWorld: true, idempotent: true },
    description: `Send ${CUSTOMERS} the people saved in ${PHONE} before the two were linked: ${CUSTOMERS} adds each one it does not have, and nobody twice. Only clients whose link is on, up to 500 a call; the answer says how many were added, already there and left. Kept in the Activity log.` }),
];
