import { describe, expect, it } from "vitest";
import { searchesNoJobPosts } from "./sectors";

const pack = (searchesJobs?: boolean) => ({ key: "p", label: "P", description: "", family: "timing_momentum", ...(searchesJobs ? { searchesJobs } : {}), concepts: [] });
const jobs = (enabled?: boolean) => ({ sources: [{ sourceType: "linkedin_jobs", ...(enabled === undefined ? {} : { enabled }) }] });

describe("a campaign whose job posts source has nothing to search", () => {
  it("is named when the source is on and no pack searches job posts (its runs find nothing)", () => {
    expect(searchesNoJobPosts([pack(), pack(false)], jobs())).toBe(true);
    expect(searchesNoJobPosts([], jobs(true))).toBe(true);
  });
  it("is not named once a pack searches job posts, or when the source is off", () => {
    expect(searchesNoJobPosts([pack(), pack(true)], jobs())).toBe(false);
    expect(searchesNoJobPosts([pack()], jobs(false))).toBe(false);
    expect(searchesNoJobPosts([pack()], { sources: [{ sourceType: "crm_engagement" }] })).toBe(false);
  });
});
