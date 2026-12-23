/**
 * The reader answers from memory, so Admin is never on a visitor's request path: null until it has
 * answered. The logo's address is kept only when it is on the connected Admin, and it is the only address
 * a room's page may load a logo from besides its own `/r/<t>/logo`.
 */
import { productWorkspaceProfile } from "@codefox/shared/contracts/workspace-profile.ts";
import { env } from "@/lib/config/env";
import { LIBRARY_APP_ID } from "@/lib/suite/app";

export const { workspaceBrand } = productWorkspaceProfile(LIBRARY_APP_ID, env);
