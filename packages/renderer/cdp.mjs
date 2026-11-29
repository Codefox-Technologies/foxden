/**
 * The Chrome DevTools Protocol over a pipe (`--remote-debugging-pipe`): Chromium reads commands on its
 * fd 3 and writes answers and events on its fd 4, each message JSON ended by a NUL. Nothing listens on a
 * port, so nothing else in the container can drive the browser, and there is no client library to keep
 * up to date: these forty lines are the whole of it.
 */
export class Cdp {
  #write;
  #next = 1;
  #pending = new Map();
  #listeners = new Set();
  #closed = null;

  /** @param {import("node:stream").Writable} input Chromium's fd 3. @param {import("node:stream").Readable} output Chromium's fd 4. */
  constructor(input, output) {
    this.#write = input;
    let buffer = Buffer.alloc(0);
    output.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (let end = buffer.indexOf(0); end !== -1; end = buffer.indexOf(0)) {
        const text = buffer.subarray(0, end).toString("utf8");
        buffer = buffer.subarray(end + 1);
        this.#receive(JSON.parse(text));
      }
    });
    output.on("close", () => this.close(new Error("the browser closed its pipe")));
    input.on("error", () => {});
  }

  #receive(message) {
    if (message.id !== undefined) {
      const waiting = this.#pending.get(message.id);
      if (!waiting) return;
      this.#pending.delete(message.id);
      if (message.error) waiting.reject(Object.assign(new Error(`${waiting.method}: ${message.error.message}`), { cdp: message.error }));
      else waiting.resolve(message.result ?? {});
      return;
    }
    for (const listen of this.#listeners) listen(message.method, message.params ?? {}, message.sessionId);
  }

  /** Sends one command (to a target's session when `sessionId` is given) and resolves with its result. */
  send(method, params = {}, sessionId) {
    if (this.#closed) return Promise.reject(this.#closed);
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject, method });
      this.#write.write(`${JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params })}\0`);
    });
  }

  /** Every event: `(method, params, sessionId)`. */
  on(listen) {
    this.#listeners.add(listen);
  }

  /** Fails every command still waiting, and every one sent after. */
  close(reason) {
    if (this.#closed) return;
    this.#closed = reason;
    for (const waiting of this.#pending.values()) waiting.reject(reason);
    this.#pending.clear();
  }
}
