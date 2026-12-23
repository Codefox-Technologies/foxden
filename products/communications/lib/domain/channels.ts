import { sql } from "drizzle-orm";
import { aiBlock, aiClient } from "@/lib/ai/client";
import { evaluationWindowDays } from "@/lib/ai/config";
import { latestPassingEvaluation } from "@/lib/ai/evaluations";
import type { AiMode } from "@/lib/ai/types";
import type { StaffUser } from "@/lib/auth/types";
import { connectorEnabled } from "@/lib/connectors";
import type { Database } from "@/lib/db/client";
import { requireLiveActor } from "./access";
import { listInboxChannels } from "./inboxes";
import { CHANNEL } from "./staff";
import type { InboxView } from "./types";

/** It never carries a credential: the queries below name their columns, and none of them is a `*_box`. */

/** `failing`: the number is connected but something stops it working (a revoked token, bad signatures). */
type WhatsAppLineState = "active" | "failing" | "disconnected" | "disabled";
export type WhatsAppLine = {
  displayNumber: string | null;
  verifiedName: string | null;
  state: WhatsAppLineState;
  /** The connection's last error code (`token_revoked`, `bad_signature`, `meta_…`), never a value of a secret. */
  lastError: string | null;
  lastEventAt: string | null;
};
/** `ok`, `unchecked` and `missing` are the channel check's own words; `failing` is Slack refusing the app. */
type SlackLineState = "ok" | "unchecked" | "missing" | "failing" | "disconnected";
type SlackLine = {
  channelLabel: string | null;
  channelUrl: string | null;
  state: SlackLineState;
};
/**
 * `suspended`: auto is chosen but no passing evaluation is on record, so it is not replying. `unavailable`: a mode is
 * chosen but no model is configured, so nothing runs.
 */
type AgentStatus = "off" | "drafting" | "answering" | "suspended" | "unavailable";
type ChannelAgent = { mode: AiMode; name: string; status: AgentStatus; handling: number };
export type ChannelView = InboxView & {
  /** Conversations not yet resolved, in total and by the medium they arrived by, and how many are mirrored in Slack. */
  open: { total: number; web: number; whatsapp: number; email: number; inSlack: number };
  whatsapp: WhatsAppLine | null;
  slack: SlackLine | null;
  agent: ChannelAgent;
};
export type ChannelsOverview = {
  inboxes: ChannelView[];
  unrouted: { whatsapp: WhatsAppLine | null; slack: { workspace: string; state: "active" | "failing" } | null };
};

type WhatsAppRow = {
  inbox_id: string | null; state: string; display_number: string | null; verified_name: string | null;
  last_event_at: Date | string | null; last_error: string | null; last_error_at: Date | string | null;
};

const iso = (value: Date | string | null) => (value === null ? null : new Date(value).toISOString());

function whatsAppLine(row: WhatsAppRow, enabled = connectorEnabled("whatsapp")): WhatsAppLine {
  // An error newer than the last event is the number's current story; an older one has been outlived.
  const errorIsCurrent = row.last_error !== null
    && (row.last_event_at === null || (row.last_error_at !== null && new Date(row.last_error_at) > new Date(row.last_event_at)));
  const state: WhatsAppLineState = !enabled
    ? "disabled"
    : row.state === "disconnected"
      ? "disconnected"
      : row.state !== "active" || errorIsCurrent ? "failing" : "active";
  return {
    displayNumber: row.display_number,
    verifiedName: row.verified_name,
    state,
    lastError: row.last_error,
    lastEventAt: iso(row.last_event_at),
  };
}

type SlackRow = {
  delivery: string | null; channel_id: string | null; channel_label: string | null;
  channel_url: string | null; channel_state: string | null;
};

function slackLine(row: SlackRow, connection: string | null): SlackLine | null {
  if (row.delivery !== "app") return null;
  const state: SlackLineState = !connection
    ? "disconnected"
    : connection !== "active"
      ? "failing"
      : row.channel_id && (row.channel_state === "ok" || row.channel_state === "missing") ? row.channel_state : "unchecked";
  return { channelLabel: row.channel_label, channelUrl: row.channel_url, state };
}

function agentStatus(mode: AiMode, available: boolean, evaluated: boolean): AgentStatus {
  if (mode === "off") return "off";
  if (!available) return "unavailable";
  if (mode === "draft") return "drafting";
  return evaluated ? "answering" : "suspended";
}

export async function listChannels(db: Database, actor: StaffUser): Promise<ChannelsOverview> {
  const live = await requireLiveActor(db, actor);
  // The one visibility rule for channels, shared with the workspace payload: this only adds to its rows.
  const inboxes = await listInboxChannels(db, live);
  const ids = inboxes.map((inbox) => inbox.id);

  // ponytail: one grouped scan of the unresolved conversations of the visible inboxes, which is the open queue —
  // small by construction. A per-inbox counter is the upgrade if the open queue ever stops being small.
  const rows = ids.length === 0 ? [] : await db.execute(sql`
    select i.id, coalesce(p.mode, 'off') as mode, coalesce(p.agent_name, 'Assistant') as agent_name,
      s.delivery, s.channel_id, s.channel_label, s.channel_url, s.channel_state,
      count(c.id)::int as open,
      count(c.id) filter (where coalesce(ci.channel, 'web') = 'whatsapp')::int as open_whatsapp,
      count(c.id) filter (where ci.channel = 'email')::int as open_email,
      count(c.id) filter (where c.handled_by = 'agent')::int as handling,
      count(c.id) filter (where exists (select 1 from slack_threads t where t.conversation_id = c.id))::int as in_slack
    from inboxes i
    left join ai_policies p on p.inbox_id = i.id
    left join slack_inbox_settings s on s.inbox_id = i.id
    left join conversations c on c.inbox_id = i.id and c.status <> 'resolved'
    ${CHANNEL}
    where i.id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
    group by i.id, p.mode, p.agent_name, s.delivery, s.channel_id, s.channel_label, s.channel_url, s.channel_state`);

  const whatsappRows = connectorEnabled("whatsapp") ? await db.execute(sql`
    select inbox_id, state, display_number, verified_name, last_event_at, last_error, last_error_at
    from whatsapp_connections order by (state <> 'disconnected') desc, connected_at desc limit 1`) : [];
  const whatsapp = whatsappRows[0] as WhatsAppRow | undefined;
  const slackRows = await db.execute(sql`select state, team_name from slack_connections where state <> 'disconnected' limit 1`);
  const slack = slackRows[0] as { state: string; team_name: string } | undefined;

  // "No model" while Admin is not connected or says it would refuse, so no channel claims an agent that cannot answer.
  const available = (await aiBlock()) === null;
  const evaluated = available && (await latestPassingEvaluation(db, aiClient().provider, evaluationWindowDays())) !== null;
  const byId = new Map(rows.map((row) => [String(row.id), row]));

  const views = inboxes.map((inbox): ChannelView => {
    const row = byId.get(inbox.id);
    const open = Number(row?.open ?? 0);
    const openWhatsApp = Number(row?.open_whatsapp ?? 0);
    const openEmail = Number(row?.open_email ?? 0);
    const mode = (row?.mode ?? "off") as AiMode;
    return {
      ...inbox,
      open: { total: open, web: open - openWhatsApp - openEmail, whatsapp: openWhatsApp, email: openEmail, inSlack: Number(row?.in_slack ?? 0) },
      whatsapp: whatsapp && whatsapp.inbox_id === inbox.id ? whatsAppLine(whatsapp) : null,
      slack: row ? slackLine(row as unknown as SlackRow, slack?.state ?? null) : null,
      agent: { mode, name: String(row?.agent_name ?? "Assistant"), status: agentStatus(mode, available, evaluated), handling: Number(row?.handling ?? 0) },
    };
  });

  // A disconnected number routes nowhere by definition, so only a live one with no inbox is reported here.
  const unroutedWhatsApp = whatsapp && whatsapp.state !== "disconnected" && whatsapp.inbox_id === null ? whatsAppLine(whatsapp) : null;
  let unroutedSlack: ChannelsOverview["unrouted"]["slack"] = null;
  if (slack) {
    const mirrored = await db.execute(sql`select 1 from slack_inbox_settings where delivery = 'app' and channel_id is not null limit 1`);
    if (!mirrored[0]) unroutedSlack = { workspace: slack.team_name, state: slack.state === "active" ? "active" : "failing" };
  }
  return { inboxes: views, unrouted: { whatsapp: unroutedWhatsApp, slack: unroutedSlack } };
}
