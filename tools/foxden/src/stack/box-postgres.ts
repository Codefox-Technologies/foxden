/**
 * The box's one Postgres server (packages/postgres/box), as `foxden init` puts it on a box: its three files embedded in
 * the binary the way `files.ts` embeds a product's, so nothing is fetched and nothing unsigned runs as root.
 * `box-postgres.sh` installs `compose.yml` and `pg_hba.conf` from the directory it sits in, so the three are written to
 * one directory beside the server's own (`BOX_SRC_DIR`), never into `BOX_DIR` itself (`install` refuses a file onto
 * itself). tests/unit/box-postgres.test.ts holds the embedded copies byte-identical to the repo's.
 */
import boxCompose from "../../../../packages/postgres/box/compose.yml" with { type: "text" };
import boxHba from "../../../../packages/postgres/box/pg_hba.conf" with { type: "text" };
import boxScript from "../../../../packages/postgres/box/box-postgres.sh" with { type: "text" };

/** The server's container, and the host name every product reaches it at. */
export const BOX_CONTAINER = "foxden-postgres";
/** Where the server's compose project, `.env` and tenants live on the box (box-postgres.sh's BOX_DIR default). */
export const BOX_DIR = "/opt/foxden-postgres";
/** Where this binary writes the three files; the script reads its siblings from the directory it runs in. */
export const BOX_SRC_DIR = `${BOX_DIR}/src`;
export const BOX_SCRIPT = `${BOX_SRC_DIR}/box-postgres.sh`;

export interface BoxServerFile {
  /** Path in `packages/postgres/box` and in `BOX_SRC_DIR`. */
  name: string;
  content: string;
  mode: number;
}

/** The three files, in the order they are written. */
export function boxServerFiles(): BoxServerFile[] {
  return [
    { name: "compose.yml", content: boxCompose as string, mode: 0o644 },
    { name: "pg_hba.conf", content: boxHba as string, mode: 0o644 },
    { name: "box-postgres.sh", content: boxScript as string, mode: 0o700 },
  ];
}
