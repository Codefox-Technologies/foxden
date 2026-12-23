import { element, type Attributes } from "@/lib/driver/xml";

export { escapeXml, xmlSafeText, element, document, type Attributes } from "@/lib/driver/xml";

export const twiml = {
  say: (text: string, a: Attributes = {}) => element("Say", a, [text]),
  play: (url: string) => element("Play", {}, [url]),
  pause: (seconds: number) => element("Pause", { length: seconds }),
  hangup: () => element("Hangup", {}),
  reject: (reason?: string) => element("Reject", { reason }),
  /** `timeLimit` is the per-leg backstop. */
  dialConference: (args: { name: string; conference: Attributes; timeLimit: number; action?: string }) =>
    element("Dial", { timeLimit: args.timeLimit, action: args.action }, [
      element("Conference", args.conference, [args.name]),
    ]),
};
