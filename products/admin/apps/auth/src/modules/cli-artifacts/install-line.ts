/**
 * The line a person installs the command-line tool with, for a code made on this Admin.
 *
 * It names this Admin's own address twice, and both matter. The script is fetched from `<origin>/cli`, and the
 * script then asks `FOXDEN_ORIGIN` for the binary, falling back to Codefox's own Admin when that is not set
 * (`DEFAULT_ORIGIN` in `public/install.sh`). A code is known only to the Admin that made it, so a line that left
 * the fallback in place sent every code made anywhere else to a server that had never heard of it (the
 * page printed Codefox's address on a customer's server).
 */

/** The installer's fallback when `FOXDEN_ORIGIN` is not set. Held to `public/install.sh` by `install-line.test.ts`. */
export const INSTALLER_DEFAULT_ORIGIN = "https://admin.codefox.ai";

export function installLine(origin: string): string {
  const base = origin.replace(/\/+$/, "");
  // On Codefox's own Admin the fallback is already right, and the line stays the short one people know.
  const from = base === INSTALLER_DEFAULT_ORIGIN ? "" : `FOXDEN_ORIGIN=${base} `;
  return `${from}FOXDEN_INSTALL_CODE=… bash -c "$(curl -fsSL ${base}/cli)"`;
}
