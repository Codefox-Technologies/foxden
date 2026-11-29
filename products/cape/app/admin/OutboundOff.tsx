import styles from "./Admin.module.css";

/**
 * The server's outbound switch, where an admin reads "ready to call" or "running" (Lists, Campaigns). `CAPE_OUTBOUND`
 * unset refuses every dial (`outbound_off`, `lib/engine/outbound.ts`), so a list ready to call or a campaign running
 * places nothing, and these screens said so nowhere. `on` is the GET's `outboundOn`; undefined (an older server) says nothing.
 */
export const OUTBOUND_OFF = "Outbound calling is switched off on this server, so nothing here is dialled. Whoever runs the server can switch it on from the server’s settings.";
export default function OutboundOff({ on }: { on: boolean | undefined }) {
  return on === false ? <p className={styles.explain} role="note">{OUTBOUND_OFF}</p> : null;
}
