import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const tsxCli = require.resolve("tsx/cli");
const botServiceRoot = fileURLToPath(new URL("../../../", import.meta.url));

/**
 * Run outside Vitest's transform so this covers the production execution path:
 * `tsx src/server.ts`. tsx/esbuild currently inserts module-scope `__name`
 * helpers into both page functions; evaluating their serialized source in a
 * fresh jsdom realm reproduces Playwright's isolated browser realm without
 * requiring browser binaries in unit-test CI.
 */
describe("Meet page evaluators under the production tsx runtime", () => {
  it(
    "serializes speaker and participant readers with their own __name shim",
    async () => {
      const program = `
        import { JSDOM } from "jsdom";
        import {
          meetSpeakerEvaluationSource,
          SPEAKER_SELECTORS,
        } from "./src/worker/join/meetSpeaker.ts";
        import {
          meetParticipantCountEvaluationSource,
          meetParticipantNamesEvaluationSource,
        } from "./src/worker/join/meet.ts";
        import {
          teamsSpeakerEvaluationSource,
          TEAMS_SPEAKER_SELECTORS,
        } from "./src/worker/join/teamsSpeaker.ts";
        import {
          teamsChatBodiesEvaluationSource,
          teamsParticipantNamesEvaluationSource,
        } from "./src/worker/join/teams.ts";

        const dom = new JSDOM(
          \`<!doctype html>
            <button aria-label="Participants (2)"></button>
            <div data-participant-id="p-alice">
              <span data-tooltip="Alice Chen">Alice Chen</span>
            </div>
            <div role="region" aria-label="Captions" aria-live="polite">
              <div class="NWpY1d">Alice Chen</div>
              <div>hello from the serialized callback</div>
            </div>\`,
          { runScripts: "outside-only" },
        );

        const speakerSource = meetSpeakerEvaluationSource(SPEAKER_SELECTORS);
        const participantSource = meetParticipantNamesEvaluationSource(
          SPEAKER_SELECTORS.badgeSel,
        );
        const countSource = meetParticipantCountEvaluationSource();
        if (!speakerSource.includes("var __name")) {
          throw new Error("speaker source omitted the tsx __name shim");
        }
        if (!participantSource.includes("var __name")) {
          throw new Error("participant source omitted the tsx __name shim");
        }
        if (!countSource.includes("var __name")) {
          throw new Error("participant-count source omitted the tsx __name shim");
        }

        const speaker = dom.window.eval(speakerSource);
        const participants = dom.window.eval(participantSource);
        const participantCount = dom.window.eval(countSource);
        if (participantCount !== 2) {
          throw new Error(
            \`participant-count evaluation failed: \${JSON.stringify(participantCount)}\`,
          );
        }
        dom.window.document.body.innerHTML = \`
          <div data-tid="closed-caption-renderer-wrapper">
            <span data-tid="author">Chen, Alice</span>
          </div>
        \`;
        const teamsSource = teamsSpeakerEvaluationSource(TEAMS_SPEAKER_SELECTORS);
        if (!teamsSource.includes("var __name")) {
          throw new Error("Teams speaker source omitted the tsx __name shim");
        }
        const teamsSpeaker = dom.window.eval(teamsSource);
        dom.window.document.body.innerHTML =
          '<div data-tid="call-roster"><div data-cid="roster-participant" aria-label="Alice Chen, Guest"></div></div>';
        const teamsParticipantsSource = teamsParticipantNamesEvaluationSource();
        if (!teamsParticipantsSource.includes("var __name")) {
          throw new Error("Teams participant source omitted the tsx __name shim");
        }
        const teamsParticipants = dom.window.eval(teamsParticipantsSource);
        dom.window.document.body.innerHTML =
          '<span data-tid="message-author-name">@arctic leave</span>' +
          '<div data-tid="messageBodyContent"><span itemtype="http://schema.skype.com/Mention">Arctic Notetaker (Guest)</span>Help</div>';
        const teamsChatSource = teamsChatBodiesEvaluationSource();
        if (!teamsChatSource.includes("var __name")) {
          throw new Error("Teams chat source omitted the tsx __name shim");
        }
        const teamsChatBodies = dom.window.eval(teamsChatSource);
        if (speaker?.speaker !== "Alice Chen" || speaker?.strategy !== "badge") {
          throw new Error(\`speaker evaluation failed: \${JSON.stringify(speaker)}\`);
        }
        if (
          !Array.isArray(participants) ||
          !participants.includes("Alice Chen")
        ) {
          throw new Error(
            \`participant evaluation failed: \${JSON.stringify(participants)}\`,
          );
        }
        if (teamsSpeaker?.speaker !== "Chen, Alice" || teamsSpeaker?.strategy !== "badge") {
          throw new Error(\`Teams speaker evaluation failed: \${JSON.stringify(teamsSpeaker)}\`);
        }
        if (!Array.isArray(teamsParticipants) || !teamsParticipants.includes("Alice Chen")) {
          throw new Error(\`Teams participant evaluation failed: \${JSON.stringify(teamsParticipants)}\`);
        }
        if (JSON.stringify(teamsChatBodies) !== JSON.stringify([{
          id: "text:Arctic Notetaker (Guest)Help",
          text: "Arctic Notetaker (Guest)Help",
          leadingMention: "Arctic Notetaker (Guest)",
          afterLeadingMention: "Help",
        }])) {
          throw new Error(\`Teams chat evaluation failed: \${JSON.stringify(teamsChatBodies)}\`);
        }
        console.log("tsx Meet serialization OK");
      `;

      const { stdout } = await execFileAsync(
        process.execPath,
        [tsxCli, "--eval", program],
        {
          cwd: botServiceRoot,
          encoding: "utf8",
          timeout: 15_000,
        },
      );

      expect(stdout).toContain("tsx Meet serialization OK");
    },
    20_000,
  );

  it(
    "serializes the Zoom speaker reader, with its per-call context, under tsx",
    async () => {
      const program = `
        import { JSDOM } from "jsdom";
        import {
          zoomSpeakerEvaluationSource,
          ZOOM_SPEAKER_SELECTORS,
        } from "./src/worker/join/zoomSpeaker.ts";

        const dom = new JSDOM(
          \`<!doctype html>
            <div class="speaker-active-container__video-frame">
              <div class="video-avatar__avatar-name">Arctic Notetaker</div>
            </div>
            <div aria-live="polite">
              <div><span>Alice Chen</span><span>hello from the serialized callback</span></div>
            </div>\`,
          { runScripts: "outside-only" },
        );
        const source = zoomSpeakerEvaluationSource(ZOOM_SPEAKER_SELECTORS, {
          selfName: "Arctic Notetaker",
          rosterNames: ["Alice Chen"],
        });
        if (!source.includes("var __name")) {
          throw new Error("Zoom speaker source omitted the tsx __name shim");
        }
        const read = dom.window.eval(source);
        if (read?.speaker !== "Alice Chen" || read?.strategy !== "roster-caption") {
          throw new Error(\`Zoom speaker evaluation failed: \${JSON.stringify(read)}\`);
        }
        console.log("tsx Zoom serialization OK");
      `;

      const { stdout } = await execFileAsync(
        process.execPath,
        [tsxCli, "--eval", program],
        {
          cwd: botServiceRoot,
          encoding: "utf8",
          timeout: 15_000,
        },
      );

      expect(stdout).toContain("tsx Zoom serialization OK");
    },
    20_000,
  );

  it(
    "serializes the proto identity init script with its own __name shim",
    async () => {
      const program = `
        import { JSDOM } from "jsdom";
        import { meetProtoIdentityInitScript } from "./src/worker/join/meetProtoIdentity.ts";

        const source = meetProtoIdentityInitScript({
          bindingName: "__b",
          debounceMs: 10,
          maxEntries: 8,
        });
        if (!source.includes("var __name")) {
          throw new Error("proto identity source omitted the tsx __name shim");
        }
        const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only" });
        class FakePC { addEventListener() {} }
        dom.window.RTCPeerConnection = FakePC;
        dom.window.eval(source);
        if (dom.window.RTCPeerConnection === FakePC) {
          throw new Error("RTCPeerConnection was not wrapped");
        }
        if (typeof dom.window.__cfxMeetProtoIdentity?.stop !== "function") {
          throw new Error("stop handle missing");
        }
        const pc = new dom.window.RTCPeerConnection();
        if (!(pc instanceof FakePC)) {
          throw new Error("wrapped constructor broke instanceof");
        }
        console.log("tsx proto identity serialization OK");
      `;

      const { stdout } = await execFileAsync(
        process.execPath,
        [tsxCli, "--eval", program],
        {
          cwd: botServiceRoot,
          encoding: "utf8",
          timeout: 15_000,
        },
      );

      expect(stdout).toContain("tsx proto identity serialization OK");
    },
    20_000,
  );

  it(
    "serializes the CSRC capture init script and its video stats reader under tsx",
    async () => {
      const program = `
        import { JSDOM } from "jsdom";
        import {
          meetCsrcCaptureInitScript,
          readMeetVideoStats,
        } from "./src/worker/join/meetCsrcCapture.ts";

        (async () => {
          const source = meetCsrcCaptureInitScript({
            bindingName: "__b",
            pollIntervalMs: 50,
            heartbeatIntervalMs: 1000,
            maxPendingPackets: 100,
            maxBatchPackets: 50,
          });
          if (!source.includes("var __name")) {
            throw new Error("capture source omitted the tsx __name shim");
          }
          const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only" });
          class FakePC {
            constructor() { this.connectionState = "connected"; }
            getReceivers() {
              return [{ track: { kind: "video", readyState: "live", muted: false } }];
            }
            async getStats() {
              return new Map([["v", {
                type: "inbound-rtp",
                kind: "video",
                bytesReceived: 1200,
                packetsReceived: 3,
                framesDecoded: 4,
                framesDropped: 0,
                frameWidth: 640,
                frameHeight: 360,
              }]]);
            }
          }
          dom.window.RTCPeerConnection = FakePC;
          dom.window.eval(source);
          const api = dom.window.__cfxMeetCsrcCapture;
          if (typeof api?.videoStats !== "function") throw new Error("videoStats missing");
          new dom.window.RTCPeerConnection();

          // Playwright ships the reader's function source into the page realm.
          const frame = {
            url: () => "https://meet.google.com/abc-defg-hij",
            evaluate: async (fn) => dom.window.eval("(" + fn.toString() + ")()"),
          };
          const stats = await readMeetVideoStats({ frames: () => [frame] });
          await api.stop();
          dom.window.close();
          if (
            stats?.pcs !== 1 ||
            stats.videoReceivers !== 1 ||
            stats.inboundBytes !== 1200 ||
            stats.maxFrameWidth !== 640
          ) {
            throw new Error(\`video stats evaluation failed: \${JSON.stringify(stats)}\`);
          }
          console.log("tsx capture serialization OK");
        })().catch((error) => {
          console.error(error);
          process.exit(1);
        });
      `;

      const { stdout } = await execFileAsync(
        process.execPath,
        [tsxCli, "--eval", program],
        {
          cwd: botServiceRoot,
          encoding: "utf8",
          timeout: 15_000,
        },
      );

      expect(stdout).toContain("tsx capture serialization OK");
    },
    20_000,
  );
});
