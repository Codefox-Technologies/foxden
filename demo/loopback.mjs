// Demo only. `node loopback.mjs 3111=corsac:3000 [...]` listens on 127.0.0.1:3111 inside the container
// that runs it and passes each connection to corsac:3000 on the compose network.
//
// Why: a product's origin is one variable that a server both calls and puts in front of a browser (a
// link to a document, an app switcher tile, a sign-in redirect). In the demo the browser reaches each
// product on localhost:311x, which inside a container is the container itself. With this running
// beside it, the browser's address works from the container too, so one value serves both.
import net from "node:net";

const pairs = process.argv.slice(2).map((arg) => {
  const match = /^(\d+)=([\w.-]+):(\d+)$/.exec(arg);
  if (!match) throw new Error(`expected <port>=<host>:<port>, got ${arg}`);
  return { listen: Number(match[1]), host: match[2], port: Number(match[3]) };
});
for (const { listen, host, port } of pairs) {
  net
    .createServer((client) => {
      const upstream = net.connect(port, host);
      client.pipe(upstream).pipe(client);
      client.on("error", () => upstream.destroy());
      upstream.on("error", () => client.destroy());
    })
    .listen(listen, "127.0.0.1");
}
console.log(`loopback: ${pairs.map((p) => `127.0.0.1:${p.listen} -> ${p.host}:${p.port}`).join(", ")}`);
