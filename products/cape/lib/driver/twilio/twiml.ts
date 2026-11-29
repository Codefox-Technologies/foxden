import { element, type Attributes } from "@/lib/driver/xml";

/** The TwiML writer is the shared XML writer (`lib/driver/xml.ts`) plus Twilio's verb helpers below. */
export { escapeXml, xmlSafeText, element, document, type Attributes, type TwimlNode } from "@/lib/driver/xml";

export const twiml = {
  say: (text: string, a: Attributes = {}) => element("Say", a, [text]),
  play: (url: string) => element("Play", {}, [url]),
  pause: (seconds: number) => element("Pause", { length: seconds }),
  hangup: () => element("Hangup", {}),
  reject: (reason?: string) => element("Reject", { reason }),
  /** A `<Dial>` wrapping a `<Conference>`; `timeLimit` is CL-4's per-leg backstop. */
  dialConference: (args: { name: string; conference: Attributes; timeLimit: number; action?: string }) =>
    element("Dial", { timeLimit: args.timeLimit, action: args.action }, [
      element("Conference", args.conference, [args.name]),
    ]),
};
