import type { ReactNode } from 'react';
import { Chip } from './controls';
import { LocalTime } from './LocalTime';
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from './Table';
import { WebhookActions, type WebhookActionsProps } from './WebhookActions';

/** One outgoing webhook endpoint as a product lists it. Never its secret: only what the row draws. */
export interface WebhookEndpointRow {
  id: string;
  /** Where it is sent. */
  url: string;
  /** The events it is sent, in the product's words, on a muted line under the address. */
  events: ReactNode;
  enabled: boolean;
  /** When it was registered. */
  createdAt: Date | string | number;
  /** The endpoint's own page (its delivery attempts), where it has one: the row and its address lead there. */
  href?: string;
}

/** The words of the endpoints table. Defaults are the suite's. */
export interface WebhooksWords {
  endpoint: string;
  status: string;
  registered: string;
  actions: string;
  enabled: string;
  paused: string;
}

const WORDS: WebhooksWords = { endpoint: 'Endpoint', status: 'Status', registered: 'Registered', actions: 'Actions', enabled: 'Enabled', paused: 'Paused' };

export interface WebhooksPanelProps extends Pick<WebhookActionsProps, 'setEnabled' | 'rotate' | 'remove'> {
  /** The table's accessible name ("Webhook endpoints"). */
  caption: string;
  /** The endpoints, newest first. */
  endpoints: readonly WebhookEndpointRow[];
  /** What an empty list says. */
  empty: { title: string; hint?: ReactNode };
  /** Draws the address as a link to `href` (the product's router link); a plain anchor when not given. */
  link?: (endpoint: WebhookEndpointRow) => ReactNode;
  /** The product's own words where they differ from the suite's. */
  words?: Partial<WebhooksWords>;
}

/**
 * A product's outgoing webhook endpoints: a row an endpoint, with its address and the events it is sent, whether it
 * is enabled or paused, when it was registered, and Pause or Resume, Rotate secret and Delete behind the row's menu
 * (`WebhookActions`). Server-renderable; the actions are the product's server actions, passed straight through. Its
 * delivery attempts are the product's own page, reached by `href`. `WebhookForm` registers an endpoint.
 */
export function WebhooksPanel({ caption, endpoints, empty, link, setEnabled, rotate, remove, words: own }: WebhooksPanelProps) {
  const w = { ...WORDS, ...own };
  return (
    <Table caption={caption} layout="fixed" stack="line">
      <THead>
        <Tr>
          <Th>{w.endpoint}</Th>
          <Th width={120}>{w.status}</Th>
          <Th width={130}>{w.registered}</Th>
          <Th width={56}>
            <span className="fx-sr-only">{w.actions}</span>
          </Th>
        </Tr>
      </THead>
      <TBody>
        {endpoints.length === 0 ? (
          <TableEmpty columns={4} bare title={empty.title} hint={empty.hint} />
        ) : (
          endpoints.map((endpoint) => (
            <Tr key={endpoint.id} href={endpoint.href}>
              <Td>
                <IdentCell
                  title={endpoint.href ? (link ? link(endpoint) : <a href={endpoint.href}>{endpoint.url}</a>) : endpoint.url}
                  titleText={endpoint.url}
                  sub={endpoint.events}
                />
              </Td>
              <Td>
                <Chip tone={endpoint.enabled ? 'success' : 'quiet'}>{endpoint.enabled ? w.enabled : w.paused}</Chip>
              </Td>
              <Td>
                <LocalTime at={endpoint.createdAt} format="date" />
              </Td>
              <Td align="end">
                <WebhookActions id={endpoint.id} name={endpoint.url} enabled={endpoint.enabled} setEnabled={setEnabled} rotate={rotate} remove={remove} />
              </Td>
            </Tr>
          ))
        )}
      </TBody>
    </Table>
  );
}
