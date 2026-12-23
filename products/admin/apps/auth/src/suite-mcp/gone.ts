/**
 * A session that cached an old list is told in the answer to its call, and a job stored under one of these
 * names in the answer to its run (`invokeScheduled`). Nothing runs under them.
 */
export const GONE: Readonly<Record<string, string>> = {
  foxden_read: "Run a tool with foxden_call, or as a command in foxden_shell: fennec list_deals --status won.",
  foxden_batch: "Run several calls as one foxden_shell script, one command each: fennec get_deal --id <id>.",
  foxden_list_toolsets: "In foxden_shell: foxden toolsets.",
  foxden_read_file: "In foxden_shell: cat /files/<name>, or foxden read /files/<name> for a PDF or an office document.",
  foxden_write_file: "In foxden_shell: write to /files/<name>; or foxden_upload_file with content_text.",
  foxden_list_files: "In foxden_shell: foxden files.",
  foxden_delete_file: "In foxden_shell: rm /files/<name>.",
  foxden_schedule: "In foxden_shell: foxden schedule add '<script>' --at 09:00 --days weekdays --timezone Europe/London.",
  foxden_list_scheduled: "In foxden_shell: foxden schedule.",
  foxden_cancel_scheduled: "In foxden_shell: foxden schedule cancel <id> (or pause, resume).",
};

const currentName = (name: string): string => name.replace(/^codefox_/, "foxden_");

/** Null for a name that is not the gateway's own. */
export function goneAnswer(name: string): string | null {
  if (!isGatewayOwnedName(name)) return null;
  const now = currentName(name);
  const instead = GONE[now];
  if (instead) return `${name} is gone. ${instead}`;
  return now === name ? null : `${name} is gone. It is called ${now} now.`;
}

export const isGatewayOwnedName = (name: string): boolean => /^(foxden|codefox)_/.test(name);
