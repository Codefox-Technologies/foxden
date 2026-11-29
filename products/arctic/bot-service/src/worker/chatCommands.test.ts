import { describe, it, expect } from "vitest";
import {
  agentActionKind,
  classifyCommand,
  parseArcticCommand,
} from "./chatCommands.js";
import {
  buildReminderPost,
  chatHelpFor,
} from "./chatGreeting.js";

describe("parseArcticCommand", () => {
  it("parses a command with an argument", () => {
    expect(parseArcticCommand("@arctic ask what's the deadline?")).toEqual({
      command: "ask",
      arg: "what's the deadline?",
    });
  });

  it("parses a bare command with no argument", () => {
    expect(parseArcticCommand("@arctic summarize")).toEqual({ command: "summarize", arg: "" });
  });

  it("defaults to help when no command word follows the trigger", () => {
    expect(parseArcticCommand("@arctic")).toEqual({ command: "help", arg: "" });
  });

  it("is case-insensitive on both the trigger and the command", () => {
    expect(parseArcticCommand("@ARCTIC Actions")).toEqual({ command: "actions", arg: "" });
  });

  it("accepts the 'hey arctic' phrasing", () => {
    expect(parseArcticCommand("hey arctic note follow up with Sam")).toEqual({
      command: "note",
      arg: "follow up with Sam",
    });
    expect(parseArcticCommand("Hey, arctic help")).toEqual({ command: "help", arg: "" });
  });

  it("tolerates a colon or comma after the trigger", () => {
    expect(parseArcticCommand("@arctic: ask anything?")).toEqual({ command: "ask", arg: "anything?" });
  });

  it("silently accepts the former Recall triggers as compatibility aliases", () => {
    expect(parseArcticCommand("@recall summarize")).toEqual({ command: "summarize", arg: "" });
    expect(parseArcticCommand("@RECALL Actions")).toEqual({ command: "actions", arg: "" });
    expect(parseArcticCommand("hey recall note follow up with Sam")).toEqual({
      command: "note",
      arg: "follow up with Sam",
    });
    expect(parseArcticCommand("Hey, recall help")).toEqual({ command: "help", arg: "" });
  });

  it("does not fire on unrelated text, including sentences starting with 'recall'", () => {
    expect(parseArcticCommand("let's recall what we discussed")).toBeNull();
    expect(parseArcticCommand("Recall the meeting from last week")).toBeNull();
    expect(parseArcticCommand("just chatting here")).toBeNull();
  });
});

describe("help text", () => {
  it("names every command with what it does, in plain words", () => {
    const help = chatHelpFor("arctic");
    for (const line of [
      "help",
      "note <text>: add to the notes",
      "stop recording / start recording",
      "actions: action items so far",
      "summarize",
      "ask <question>",
      "raise: unfinished items from earlier meetings",
      "link",
      "leave",
    ]) {
      expect(help).toContain(line);
    }
  });
});
