import { Alert, ReadOnlyNote } from "@brand/react/Notice";

/**
 * Said at the top of a server page only when something is wrong: server actions are on, and the server did not
 * answer. A server that has no actions at all gets no notice (product owner: a banner that sends a
 * person to a command line is what this console exists to replace); its pages show what is set, without buttons.
 */
export function ServerActionsOff({ state }: { state: "off" | "unreachable" }) {
  if (state === "off") return null;
  return <Alert tone="warning" title="The server is not answering Admin">
    This page shows what each product last reported. The buttons are back when the server answers.
  </Alert>;
}

/**
 * Said at the top of a page whose settings the playground's shared demo keeps off (`isDemoVisitor` in
 * `modules/signin/demo-door.ts`): what is shown is read only, and where the visitor can try things instead.
 */
export function DemoKeepsOff() {
  return <ReadOnlyNote title="Kept off in the demo">
    This is a shared demo, so sign-in, email, AI keys, products and the server stay as they are. People, product access and Activity are yours to try.
  </ReadOnlyNote>;
}
