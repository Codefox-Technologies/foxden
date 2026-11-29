/**
 * The company's brand as Foxden Admin holds it (AGENTS.md, "Settings: whose, and where"; the workspace profile,
 * `@codefox/shared/contracts/workspace-profile.ts`): its accent and where its logo is served. A room that follows
 * the organisation's brand wears Library's own value where one is set (Settings, Brand) and the company's for the
 * rest (`overCompanyBrand`, in ./org.ts).
 *
 * The shared reader answers from memory and refreshes behind the caller, so Admin is never on a visitor's request
 * path: until it has answered, and whenever Library runs alone, this is null and the room wears what Library holds.
 * Nothing here is written to a table. The logo's address is kept only when it is on the Admin this Library is
 * connected to (`profileFrom`, in the reader), and it is the only address a room's page ever loads a logo from
 * besides its own `/r/<t>/logo`.
 */
import { productWorkspaceProfile } from "@codefox/shared/contracts/workspace-profile.ts";
import { env } from "@/lib/config/env";
import { LIBRARY_APP_ID } from "@/lib/suite/app";

export const { workspaceBrand } = productWorkspaceProfile(LIBRARY_APP_ID, env);
