import "server-only";
import { enabledServerExtensionRegistrations } from "./registry.server";

export interface TranscriptPersistedEvent {
  botId: string;
}

export interface MeetingFinishedEvent {
  botId: string;
}

export interface ServerExtensionEventMap {
  onTranscriptPersisted: TranscriptPersistedEvent;
  onMeetingFinished: MeetingFinishedEvent;
  onServerStart: undefined;
}

export type ServerExtension = { id: string } & {
  [K in keyof ServerExtensionEventMap]?: (
    event: ServerExtensionEventMap[K],
  ) => void | Promise<void>;
};

/**
 * A registration keeps proprietary implementation modules behind a lazy
 * boundary. Disabled distributions return no registration, so their server
 * paths neither import nor execute the feature runtime.
 */
export interface ServerExtensionRegistration {
  id: string;
  load: () => Promise<ServerExtension>;
}

function errorCode(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}

/**
 * Run one semantic lifecycle hook across the enabled distribution extensions.
 * Extensions are isolated from Arctic's core write path: one missing or broken
 * optional feature is logged without preventing the remaining hooks from
 * receiving the event.
 */
export async function dispatchServerExtensions<K extends keyof ServerExtensionEventMap>(
  hook: K,
  event: ServerExtensionEventMap[K],
  registrations: readonly ServerExtensionRegistration[] = enabledServerExtensionRegistrations(),
): Promise<void> {
  for (const registration of registrations) {
    try {
      const extension = await registration.load();
      const handler = extension[hook] as
        | ((value: ServerExtensionEventMap[K]) => void | Promise<void>)
        | undefined;
      if (handler) await handler(event);
    } catch (error) {
      console.error(`[extension:${registration.id}] ${hook} failed: ${errorCode(error)}`);
    }
  }
}

export function onTranscriptPersisted(event: TranscriptPersistedEvent): Promise<void> {
  return dispatchServerExtensions("onTranscriptPersisted", event);
}

export function onMeetingFinished(event: MeetingFinishedEvent): Promise<void> {
  return dispatchServerExtensions("onMeetingFinished", event);
}

export function onServerStart(): Promise<void> {
  return dispatchServerExtensions("onServerStart", undefined);
}
