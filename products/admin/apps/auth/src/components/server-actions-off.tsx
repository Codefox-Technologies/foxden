import { Alert, ReadOnlyNote } from "@brand/react/Notice";

/**
 * Only when server actions are on and the server did not answer. A server with none gets no notice, and never
 * a command line to go to.
 */
export function ServerActionsOff({ state }: { state: "off" | "unreachable" }) {
  if (state === "off") return null;
  return <Alert tone="warning" title="The server is not answering Admin">
    This page shows what each product last reported. The buttons are back when the server answers.
  </Alert>;
}

export function DemoKeepsOff() {
  return <ReadOnlyNote title="Kept off in the demo">
    This is a shared demo, so sign-in, email, AI keys, products and the server stay as they are. People, product access and Activity are yours to try.
  </ReadOnlyNote>;
}
