// Types for app-launcher.mjs, which stays plain JS so an image runs it under bare `node`.
import type { EventEmitter } from "node:events";

export interface LaunchCommand {
  name: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
}

export interface SuperviseOptions {
  /** ms a child gets after SIGTERM before SIGKILL (default 25 000). */
  grace?: number;
  log?: (line: string) => void;
  /** Where SIGTERM and SIGINT are heard; the process by default. */
  signalsFrom?: Pick<EventEmitter, "on" | "off">;
}

export declare function supervise(commands: LaunchCommand[], options?: SuperviseOptions): Promise<number>;
export declare function workerInApp(env?: Record<string, string | undefined>): boolean;
export declare function runLauncher(commands: LaunchCommand[], options?: SuperviseOptions): Promise<never>;
