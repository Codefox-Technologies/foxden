import { describe, expect, it } from "vitest";
import { boardStages, convertHref, discoveryDrop } from "./discovery";

const open = { isWon: false, isLost: false };
const stage = (key: string, onBoard: boolean, active = true) => ({ key, onBoard, active });

describe("lead stages on the Opportunities board", () => {
  it("are the active stages ticked Worked on the Opportunities board, in the strip's order", () => {
    const stages = [stage("new", false), stage("contacted", true), stage("discovery_booked", true), stage("site_visit", true, false), stage("discovery_completed", true)];
    expect(boardStages(stages)).toEqual(["contacted", "discovery_booked", "discovery_completed"]);
    expect(boardStages([stage("new", false)])).toEqual([]);
  });

  it("moves onto sat with the day it happened, and onto any other lead column with the lead's own move", () => {
    expect(discoveryDrop("discovery_booked", "discovery_completed")).toBe("sat");
    expect(discoveryDrop("discovery_completed", "discovery_booked")).toBe("move");
    expect(discoveryDrop("contacted", "discovery_booked")).toBe("move");
    expect(discoveryDrop("discovery_booked", "discovery_booked")).toBeNull();
  });

  // Onto Qualified (any open stage) is the convert dialog, and only from Discovery sat.
  it("converts from sat onto an opportunity stage, and asks for sat first from booked", () => {
    expect(discoveryDrop("discovery_completed", open)).toBe("convert");
    expect(discoveryDrop("discovery_booked", open)).toBe("satFirst");
    expect(discoveryDrop("discovery_booked", open, ["discovery_booked", "discovery_completed"])).toBe("convert");
    expect(convertHref("lead_1")).toBe("/leads/lead_1?convert=1");
  });

  it("never drops a lead straight onto Won or Lost", () => {
    expect(discoveryDrop("discovery_completed", { isWon: true, isLost: false })).toBeNull();
    expect(discoveryDrop("discovery_booked", { isWon: false, isLost: true })).toBeNull();
  });
});
