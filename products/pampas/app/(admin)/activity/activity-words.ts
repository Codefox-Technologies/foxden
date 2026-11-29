/** What an audit action did, in plain words, as the verb after who did it ("Bea published a form"). */
const VERBS: Record<string, string> = {
  "ai.brief": "briefed a response with AI",
  "ai.brief.attach": "attached an AI brief to Fennec",
  "ai.summarise": "summarised responses with AI",
  "api_key.create": "created an API key",
  "api_key.revoke": "revoked an API key",
  "delivery.dead": "gave up on a delivery",
  "delivery.failed": "could not deliver to a destination",
  "delivery.replay": "replayed a delivery",
  "delivery.sent": "delivered to a destination",
  "destination.auto_disable": "turned off a failing destination",
  "destination.create": "added a destination",
  "destination.delete": "deleted a destination",
  "destination.enable": "turned a destination on",
  "destination.rotate_secret": "rotated a webhook secret",
  "destination.test": "sent a test delivery",
  "destination.update": "changed a destination",
  "export.request": "exported responses",
  "font.install": "installed a font",
  "font.remove": "removed a font",
  "form.ai_toggle": "changed AI for a form",
  "form.captcha_mode": "changed a form's captcha",
  "form.create": "created a form",
  "form.delete": "deleted a form",
  "form.definition_update": "edited a form",
  "form.duplicate": "duplicated a form",
  "form.head_html_update": "changed a form's page head",
  "form.import": "imported a form",
  "form.link_template": "changed a form's respondent link",
  "form.og_toggle": "changed a form's link preview",
  "form.origins_update": "changed where a form may be embedded",
  "form.password_update": "changed a form's password",
  "form.preview_draft": "previewed a draft",
  "form.publish": "published a form",
  "form.reopen": "reopened a form",
  "form.soft_limit": "changed a form's response limit",
  "form.test_mode": "turned test mode on or off for a form",
  "form.unpublish": "closed a form",
  "form.update": "changed a form's settings",
  "instance.captcha_clear": "removed the captcha keys",
  "instance.captcha_update": "saved the captcha keys",
  "instance.settings_update": "changed the workspace settings",
  "pairing.clear": "disconnected Fennec",
  "pairing.set": "connected Fennec",
  "recipient.add": "added a recipient",
  "recipient.delete": "removed a recipient",
  "recipient.invite": "invited a recipient",
  "recipient.prefill": "prefilled a recipient's answers",
  "recipient.remind_now": "sent a reminder",
  "recipient.stop_reminders": "stopped reminders",
  "response.delete": "deleted a response",
  "response.edit": "edited a response",
  "response.restore": "restored a response",
  "response.spam_accept": "accepted a suspected spam response",
  "response.submit": "submitted a response",
  "system.digest_sweep": "sent the destination digests",
  "system.email_ceiling": "stopped sending respondent email at the daily limit",
  "system.owner_digest": "sent the managers' digest",
  "system.purge_test": "purged test responses",
  "system.reminder_sweep": "sent the due reminders",
  "system.retention_sweep": "deleted responses past their retention",
  "theme_preset.create": "saved a theme",
  "theme_preset.delete": "deleted a theme",
  "user.agent_provisioned": "added an agent",
  "user.role_changed": "changed someone's role",
  "version.restore": "restored a version into the working copy",
  "version.withdraw": "withdrew a version",
};

/** An action the map does not know yet still reads as words: "form.og_toggle" → "form og toggle". */
export function activityVerb(action: string, meta?: Record<string, unknown>): string {
  // A suspected-spam response deleted from its spam banner is audited as a delete with reason "spam".
  if (action === "response.delete" && meta?.reason === "spam") return "rejected a response as spam";
  return VERBS[action] ?? action.replace(/[._]/g, " ");
}

/**
 * Who did it: a person's email, or the plain name of a machine or a visitor. An MCP call is a machine line
 * naming who made it, the agent identity or the person whose AI it was, by name, when that is known. An API key
 * call names the key by its label and the person who created it.
 */
export function activityActor(actorLabel: string, actorName?: string | null): { name: string; machine: boolean; person: boolean } {
  if (actorLabel.includes("@")) return { name: actorLabel, machine: false, person: true };
  switch (actorLabel) {
    case "system": return { name: "Pampas", machine: true, person: false };
    case "mcp": {
      // Through an assistant, so an agent's change is never taken for one made on screen.
      const person = actorName?.trim();
      return { name: person ? `${person}, through an assistant` : "An agent", machine: true, person: false };
    }
    case "api key": return { name: actorName?.trim() || "An API key", machine: true, person: false };
    case "respondent": return { name: "A respondent", machine: false, person: false };
    default: return { name: actorLabel, machine: false, person: false };
  }
}
