/**
 * Loaded into every program of the suite container whose port the supervisor holds (`node --import`, its row's
 * `listens`): when the program listens on that port, it listens on the socket it was handed instead of opening one.
 *
 * The supervisor opened the port before any program ran and never lets go of it, so no other program can take it,
 * not even while this one is down (supervisor.mjs, "Ports are held"). The program is none the wiser: `listen` calls
 * back, and `address()` says the same port. A connection that arrives while the program restarts waits in the
 * socket's queue for the new one.
 *
 * SUITE_PORT_FDS is `<port>=<fd>`, comma-separated. It is taken out of the environment at once: a process this
 * program starts has no such socket.
 */
import { Server } from "node:net";

/** `<port>=<fd>` pairs as a Map of port to fd; anything else is dropped. */
export function parseHeld(raw) {
  const held = new Map();
  for (const pair of (raw ?? "").split(",")) {
    const m = /^([1-9][0-9]*)=([1-9][0-9]*)$/.exec(pair.trim());
    if (m) held.set(Number(m[1]), Number(m[2]));
  }
  return held;
}

/** `listen` that takes a held port's socket for that port, and is the original for everything else. */
export function heldListen(original, held) {
  return function listen(...args) {
    const [first] = args;
    const port = first !== null && typeof first === "object" ? first.port : first;
    const fd = port === undefined || port === null || port === "" ? undefined : held.get(Number(port));
    if (fd === undefined) return original.apply(this, args);
    const done = args.findLast((a) => typeof a === "function");
    return original.call(this, { fd }, ...(done ? [done] : []));
  };
}

const held = parseHeld(process.env.SUITE_PORT_FDS);
delete process.env.SUITE_PORT_FDS;
if (held.size > 0) Server.prototype.listen = heldListen(Server.prototype.listen, held);
