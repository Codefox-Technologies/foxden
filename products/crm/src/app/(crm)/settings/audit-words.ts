import { humanizeOption } from "@/modules/leads/constants";

export function auditWords(key: string): string {
  return humanizeOption(key.replace(/\./g, " "));
}
