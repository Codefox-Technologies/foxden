/**
 * All of stdin, once: the way a secret (`config set --stdin`), an env dump
 * (`init --env-file -`, `config import -`) or any other piped document
 * reaches a command. Every command takes it as an injectable seam so a test
 * hands over a string and no test ever blocks on a real stdin.
 */
export async function readAllStdin(): Promise<string> {
  return await new Response(Bun.stdin.stream()).text();
}
