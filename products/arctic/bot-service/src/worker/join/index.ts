import type { Platform } from "../../types.js";
import type { JoinModule } from "./types.js";
import { meet } from "./meet.js";
import { zoom } from "./zoom.js";
import { teams } from "./teams.js";

/** Pick the join module for a platform. */
export function joinModuleFor(platform: Platform): JoinModule {
  switch (platform) {
    case "google_meet":
      return meet;
    case "zoom":
      return zoom;
    case "teams":
      return teams;
    default:
      throw new Error(`Unsupported meeting platform: ${platform}`);
  }
}

export type { JoinModule };
