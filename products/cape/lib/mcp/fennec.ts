import * as fennec from "@/app/api/admin/fennec/route";
import * as link from "@/app/api/admin/fennec/[clientId]/route";
import * as test from "@/app/api/admin/fennec/[clientId]/test/route";
import * as resend from "@/app/api/admin/fennec/deliveries/[deliveryId]/resend/route";
import { linkPut } from "@/lib/fennec/admin";
import { READ, SET, WRITE, id, tool } from "./define";

const clientId = { clientId: { arg: "clientId", describe: id("client", "get_fennec_link") } };

/** Settings → Fennec: the link that sends each call to the Fennec CRM, and what was sent. */
export const fennecTools = [
  tool({ name: "get_fennec_link", title: "Fennec link", screen: "/admin/fennec", route: fennec, method: "GET", path: "/api/admin/fennec", hints: READ,
    description: "Whether this server holds the Fennec link's secret, each client's switch, Fennec org and last test, and the last 100 deliveries with their state." }),
  tool({ name: "set_fennec_link", title: "Switch a client's Fennec link", screen: "/admin/fennec", route: link, method: "PUT", path: "/api/admin/fennec/[clientId]", params: clientId,
    body: linkPut, hints: { ...SET, openWorld: true }, description: "Switch one client's Fennec link on or off and name its Fennec org. On, its calls are sent to Fennec. Access-logged." }),
  tool({ name: "test_fennec_link", title: "Test the Fennec link", screen: "/admin/fennec", route: test, method: "POST", path: "/api/admin/fennec/[clientId]/test", params: clientId,
    hints: { ...WRITE, openWorld: true, idempotent: true }, description: "Test connection: a signed lookup in Fennec of a number nobody has. Reaches Fennec. Access-logged." }),
  tool({ name: "resend_fennec_delivery", title: "Send a delivery again", screen: "/admin/fennec", route: resend, method: "POST", path: "/api/admin/fennec/deliveries/[deliveryId]/resend",
    params: { deliveryId: { arg: "deliveryId", describe: id("delivery", "get_fennec_link") } }, hints: { ...WRITE, openWorld: true },
    description: "Send a dead delivery to Fennec again, with fresh attempts (Send again). Refused unless it is dead, or once Cape deleted the call's data. Access-logged." }),
];
