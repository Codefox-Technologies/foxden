import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { FormDefinitionSchema } from "@codefoxai/pampas-core";
import { Form } from "../src/index";
import { writeLocal } from "../src/storage";

/** A file the server deleted while the person was away: its question says so, on the way back in and until it is answered. */
const definition = FormDefinitionSchema.parse({
  schemaVersion: 1,
  pages: [{ id: "p1" }, { id: "p2" }],
  fields: [
    { id: "cv", key: "cv", type: "file_upload", label: "CV", pageId: "p1" },
    { id: "why", key: "why", type: "short_text", label: "Why you", pageId: "p2" },
  ],
  screens: { thankYou: { title: "Thanks" } },
});
const draft = { status: "draft", formKey: "apply", versionNumber: 1, definition, disclosure: { text: "" }, answers: { cv: [], why: "Because" }, filesRemoved: ["cv"], hidden: {}, currentPageId: "p2", updatedAt: "2026-12-01T00:00:00Z", startedAt: "2026-12-01T00:00:00Z" };
const GONE = /A file you added earlier has been deleted/;

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const body = url.includes("/drafts/") ? draft : { key: "apply", versionNumber: 1, definition, closed: false };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }));
});

it("an emailed resume link opens on the question that lost its file", async () => {
  render(<Form resumeToken="tok" baseUrl="" />);
  expect(await screen.findByText(GONE)).toBeTruthy();
  // Going on without it is allowed, and coming back still says it.
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  await waitFor(() => expect(screen.queryByText(GONE)).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(await screen.findByText(GONE)).toBeTruthy();
});

it("the copy in this browser drops the file as well", async () => {
  writeLocal("apply", { resumeToken: "tok", answers: { cv: ["fil_gone"], why: "Because" }, currentPageId: "p2", updatedAt: "2026-12-01T00:00:00Z" });
  render(<Form formKey="apply" baseUrl="" />);
  expect(await screen.findByText(GONE)).toBeTruthy();
  expect(screen.queryByText("fil_gone")).toBeNull();
});
