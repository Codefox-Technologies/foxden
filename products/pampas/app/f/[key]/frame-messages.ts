export type PampasFrameMessage =
  | { type: "pampas:height"; v: 1; form: string; height: number }
  | { type: "pampas:submitted"; v: 1; form: string };

/** What a framed form says to the page around it: nothing about the person or their answers. */
// The shapes are `pampasFrameMessageSchema`'s (the shared contract), which the test holds them to. That module is not
// imported here because the form ships to the browser and the module signs requests with node's crypto.
export function heightMessage(form: string, measured: number): PampasFrameMessage {
  return { type: "pampas:height", v: 1, form, height: Math.min(20_000, Math.max(0, Math.ceil(measured))) };
}

export function submittedMessage(form: string): PampasFrameMessage {
  return { type: "pampas:submitted", v: 1, form };
}
