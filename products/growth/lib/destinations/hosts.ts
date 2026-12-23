/**
 * The hosts a Teams channel's Workflows address is known to live on. An address elsewhere is warned about, never
 * refused: Microsoft moved Workflows addresses off logic.azure.com without naming every new host, so the test post
 * decides.
 */
export const TEAMS_HOST_SUFFIXES: readonly string[] = [".logic.azure.com", ".environment.api.powerplatform.com", ".api.powerplatform.com"];

export const SLACK_HOST = "hooks.slack.com";

export const knownTeamsHost = (host: string): boolean => TEAMS_HOST_SUFFIXES.some((suffix) => host.toLowerCase().endsWith(suffix));
