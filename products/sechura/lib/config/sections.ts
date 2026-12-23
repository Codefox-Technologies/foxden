import type { WorkspaceSection } from "./workspace-file";
import { CORE_SECTIONS } from "./sections/core";
import { portalSection } from "@/lib/portal/section";
import { accessRulesSection, roleBundlesSection } from "@/lib/access/rules/section";
import { CLIENT_ACCOUNTS_SECTION } from "@/lib/clients/section";
import { WORKSPACE_SETTINGS_SECTION } from "@/lib/core/workspace/section";

/**
 * One line per section. A section module imports the `WorkspaceSection` type only, so this list never
 * forms a runtime import cycle with workspace-file.ts.
 */
export const WORKSPACE_SECTIONS: readonly WorkspaceSection[] = [
  ...CORE_SECTIONS,
  portalSection as WorkspaceSection,
  roleBundlesSection, accessRulesSection,
  CLIENT_ACCOUNTS_SECTION as WorkspaceSection,
  WORKSPACE_SETTINGS_SECTION as WorkspaceSection,
];
