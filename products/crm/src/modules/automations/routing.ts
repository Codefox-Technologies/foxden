/** A rule that only routes new leads (K5): lead_created, one assign_owner, at most a channel filter. */
export interface RoutingRule {
  id: string;
  name: string;
  brandId: string | null;
  mode: "round_robin" | "fixed";
  userId?: string;
  userIds?: string[];
  sources?: string[];
}

type Raw = { trigger: string; conditions: Record<string, unknown>; actions: Array<Record<string, unknown>> };

/** The rule as the routing form edits it, or null when it does more than route (the JSON editor keeps it). */
export function routingRuleOf(rule: Raw & { id: string; name: string; brandId: string | null }): RoutingRule | null {
  const [action, ...more] = rule.actions;
  if (rule.trigger !== "lead_created" || more.length || action?.type !== "assign_owner") return null;
  if (Object.keys(rule.conditions).some((k) => k !== "source" && k !== "sources")) return null;
  const c = rule.conditions as { source?: string; sources?: string[] };
  const a = action as { mode: "round_robin" | "fixed"; userId?: string; userIds?: string[] };
  return { id: rule.id, name: rule.name, brandId: rule.brandId, mode: a.mode, userId: a.userId, userIds: a.userIds, sources: c.sources ?? (c.source ? [c.source] : undefined) };
}
