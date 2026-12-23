export type ChassisFragmentName =
  | "inbox@1"
  | "job_outbox@1"
  | "suite_event_outbox@1"
  | "mcp_audit_rail@1"
  | "mcp_oauth@1"
  | "access_fold@1"
  | "api_idempotency@1";
export declare const CHASSIS_FRAGMENTS: Readonly<Record<ChassisFragmentName, string>>;
export declare function expandChassis(body: string, file?: string): string;
