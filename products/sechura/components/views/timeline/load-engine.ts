import type * as Dhtmlx from "dhtmlx-gantt";
import type { TimelineEngine } from "./engine-types";

/** The installed dhtmlx-gantt; app/vendor serves only this version. */
export const DHTMLX_VERSION = "10.0.3";
export const DHTMLX_URL = `/vendor/dhtmlx-gantt/${DHTMLX_VERSION}/dhtmlxgantt.es.js`;

/**
 * One shared load. dhtmlx-gantt comes as a native ES module from app/vendor, because that compiles off the
 * main thread.
 */
let loading: Promise<TimelineEngine> | null = null;
let failures = 0;
export function loadTimelineEngine(): Promise<TimelineEngine> {
  loading ??= Promise.all([
    import("./engine"),
    import(/* webpackIgnore: true */ /* turbopackIgnore: true */ failures ? `${DHTMLX_URL}?try=${failures}` : DHTMLX_URL) as Promise<typeof Dhtmlx>,
  ]).then(([m, lib]) => m.timelineEngineWith(lib)).catch((e) => { loading = null; failures++; throw e; }); // a browser keeps a failed module by its address, so Try again asks at a new one
  return loading;
}
