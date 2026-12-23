import { SUITE_DOOR_HEADER } from "@codefox/shared/suite/message.ts";

export interface PracticeAnswer {
  status: number;
  body: unknown;
}

/** A practice app's suite door as a `fetch`, in this process: no socket is opened, no name looked up. */
export function practiceDoor(origin: string, app: string, answer: (message: string, data: unknown) => PracticeAnswer): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.origin !== origin) throw new Error(`The practice ${app} answers only its own address.`);
    const { message, data } = JSON.parse(String(init?.body)) as { message: string; data: unknown };
    const said = answer(message, data);
    return Response.json(said.body, { status: said.status, headers: { [SUITE_DOOR_HEADER]: "1" } });
  }) as typeof fetch;
}
