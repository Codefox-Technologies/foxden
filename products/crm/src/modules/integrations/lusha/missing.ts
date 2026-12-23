import { serverSettingPlace } from "@codefox/shared/access";
import { serverSetupUrl } from "@/modules/access/workspace-profile";

/** Points at Admin while Admin is connected. */
export const lushaMissing = (): string => `Lusha isn't set up. Its API key goes ${serverSettingPlace(serverSetupUrl() !== null, "Fennec", "fennec")}.`;
