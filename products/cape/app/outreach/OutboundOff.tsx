import { Alert } from "@/packages/brand/react/Notice";

/** An older server does not say: `on` is then undefined, and nothing is drawn. */
export default function OutboundOff({ on }: { on: boolean | undefined }) {
  return on === false ? <Alert tone="warning" title="Calling out is switched off on this server">
    Nobody here is called until it is switched on. Whoever runs the server can switch it on.</Alert> : null;
}
