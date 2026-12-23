import type { ReactNode } from 'react';
import { Chip } from './controls';
import { Icon } from './icons';
import { LocalTime } from './LocalTime';
import type { ConfirmOptions } from './overlay';
import { RowActions } from './RowActions';
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from './Table';

type Instant = Date | string | number;

/** One API key as a product lists it. The digest never reaches the page: only what the row draws. */
export interface ApiKeyRow {
  /** The key's id, handed to `revoke`. */
  id: string;
  /** What the key is for, as the person who made it named it. */
  label: string;
  /** A muted line under the label: who the key acts for, or the key's prefix. */
  sub?: ReactNode;
  /** The key's scope in the product's words ("Read-only"), drawn as a quiet chip in the Scope column. */
  scope?: ReactNode;
  /** When it was made. */
  createdAt: Instant;
  /** When a request last used it; none draws the Never word. */
  lastUsedAt?: Instant | null;
  /** When it stops working, for a product whose keys expire (`expiry`); none draws the Never word. */
  expiresAt?: Instant | null;
  /** A revoked key the product still lists: drawn with the Revoked chip in place of its actions. */
  revoked?: boolean;
}

/** The words of the keys table. Defaults are the suite's; a product passes its own where they differ. */
export interface ApiKeysWords {
  key: string;
  scope: string;
  created: string;
  lastUsed: string;
  expires: string;
  /** The actions column's heading, read by a screen reader only. */
  actions: string;
  never: string;
  expired: string;
  revoked: string;
  /** The row menu's one entry. */
  revoke: string;
}

const WORDS: ApiKeysWords = {
  key: 'Key',
  scope: 'Scope',
  created: 'Created',
  lastUsed: 'Last used',
  expires: 'Expires',
  actions: 'Actions',
  never: 'Never',
  expired: 'Expired',
  revoked: 'Revoked',
  revoke: 'Revoke',
};

export interface ApiKeysPanelProps {
  /** The table's accessible name ("API keys"). */
  caption: string;
  /** The keys, newest first. */
  keys: readonly ApiKeyRow[];
  /** Revokes one key: a server action taking the key's id passes straight through from a server component. A
   *  returned `{ error }` is shown as a toast. */
  revoke: (id: string) => unknown;
  /** The question asked before revoking; defaults to the suite's ("Revoke the key “Zapier”?"). */
  revokeConfirm?: (key: ApiKeyRow) => ConfirmOptions;
  /** The toast once a key is revoked; defaults to "Revoked the key Zapier". */
  revokedNotice?: (key: ApiKeyRow) => string;
  /** Draws the Scope column, for a product whose keys have one. */
  scopes?: boolean;
  /** Draws the Expires column, for a product whose keys expire. */
  expiry?: boolean;
  /** What an empty list says. */
  empty: { title: string; hint?: ReactNode };
  /** The empty state's heading level, under the product's own section heading. */
  headingLevel?: 2 | 3;
  /** The product's own words where they differ from the suite's. */
  words?: Partial<ApiKeysWords>;
}

const isPast = (at: Instant, now: number) => new Date(at).getTime() <= now;

/**
 * A product's API keys: a row a key, with what it is for, its scope, when it was made, last used and expires, and
 * Revoke behind the row's menu, asked first. Server-renderable; the product keeps its own query, its own actions and
 * its own words, and draws `ApiKeyForm` beside it to make a key.
 */
export function ApiKeysPanel({ caption, keys, revoke, revokeConfirm, revokedNotice, scopes = false, expiry = false, empty, headingLevel, words: own }: ApiKeysPanelProps) {
  const w = { ...WORDS, ...own };
  const columns = 4 + (scopes ? 1 : 0) + (expiry ? 1 : 0);
  // Read once per render: whether a key has expired is decided when the page is drawn.
  const now = Date.now();
  return (
    <Table caption={caption} layout="fixed" stack="line">
      <THead>
        <Tr>
          <Th>{w.key}</Th>
          {scopes ? <Th width={130}>{w.scope}</Th> : null}
          <Th width={170}>{w.created}</Th>
          <Th width={170}>{w.lastUsed}</Th>
          {expiry ? <Th width={130}>{w.expires}</Th> : null}
          <Th width={96}>
            <span className="fx-sr-only">{w.actions}</span>
          </Th>
        </Tr>
      </THead>
      <TBody>
        {keys.length === 0 ? (
          <TableEmpty columns={columns} bare headingLevel={headingLevel} title={empty.title} hint={empty.hint} />
        ) : (
          keys.map((key) => (
            <Tr key={key.id}>
              <Td>
                <IdentCell title={key.label} sub={key.sub} />
              </Td>
              {scopes ? <Td>{key.scope ? <Chip tone="quiet">{key.scope}</Chip> : null}</Td> : null}
              <Td>
                <LocalTime at={key.createdAt} format="datetime" />
              </Td>
              <Td>{key.lastUsedAt ? <LocalTime at={key.lastUsedAt} format="datetime" /> : w.never}</Td>
              {expiry ? (
                <Td>
                  {!key.expiresAt ? (
                    w.never
                  ) : isPast(key.expiresAt, now) ? (
                    <Chip tone="warning">{w.expired}</Chip>
                  ) : (
                    <LocalTime at={key.expiresAt} format="date" />
                  )}
                </Td>
              ) : null}
              <Td align="end">
                {key.revoked ? (
                  <Chip tone="quiet" icon={<Icon name="ban" size={14} />}>
                    {w.revoked}
                  </Chip>
                ) : (
                  // Destructive and immediate: anything still using the key is refused from its next request.
                  <RowActions
                    label={`Actions for ${key.label}`}
                    actions={[
                      {
                        label: w.revoke,
                        tone: 'danger',
                        run: revoke.bind(null, key.id),
                        done: revokedNotice ? revokedNotice(key) : `Revoked the key ${key.label}`,
                        confirm: revokeConfirm
                          ? revokeConfirm(key)
                          : {
                              title: `Revoke the key “${key.label}”?`,
                              message: 'Anything using it stops working at once. A revoked key cannot be turned back on.',
                              confirmLabel: 'Revoke key',
                            },
                      },
                    ]}
                  />
                )}
              </Td>
            </Tr>
          ))
        )}
      </TBody>
    </Table>
  );
}
