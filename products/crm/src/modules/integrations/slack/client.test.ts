import { describe, expect, it } from "vitest";
import { slackClient, SlackError, type SlackFetch } from "./client";

const TOKEN = "xoxb-1111-2222-secretsecretsecret";

/** A Slack that answers every call with `body` (or throws `fail`), and records what it was asked. */
function fakeSlack(answer: (method: string, params: Record<string, unknown>) => unknown, status = 200) {
  const calls: Array<{ method: string; httpMethod: string; params: Record<string, unknown>; headers: Headers }> = [];
  const fetch: SlackFetch = async (url, init) => {
    const u = new URL(url);
    const method = u.pathname.replace(/^\/api\//, "");
    const params =
      init.method === "POST" ? (JSON.parse(String(init.body)) as Record<string, unknown>) : Object.fromEntries(u.searchParams);
    calls.push({ method, httpMethod: String(init.method), params, headers: new Headers(init.headers) });
    const body = answer(method, params);
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  };
  return { fetch, calls, client: slackClient({ token: TOKEN, origin: "https://slack.example.test/", fetch }) };
}

/** The refusal a call made, as the caller sees it. */
async function refusal(run: () => Promise<unknown>): Promise<SlackError> {
  try {
    await run();
  } catch (err) {
    if (err instanceof SlackError) return err;
    throw err;
  }
  throw new Error("expected a refusal");
}

describe("slackClient", () => {
  it("reads with GET and the token in the header only, and posts JSON with unfurling off", async () => {
    const slack = fakeSlack((method) =>
      method === "chat.postMessage"
        ? { ok: true, ts: "1759800000.000100" }
        : { ok: true, messages: [{ ts: "1759800000.000100", text: "hi" }], response_metadata: { next_cursor: "dXNlcjpVMDYx" } },
    );
    const page = await slack.client.history({ channel: "C0OUT", oldest: "1759000000.000000" });
    expect(page).toEqual({ messages: [{ ts: "1759800000.000100", text: "hi" }], nextCursor: "dXNlcjpVMDYx" });
    expect(await slack.client.postMessage({ channel: "C0OUT", text: "a" })).toEqual({ ts: "1759800000.000100" });

    const [read, post] = slack.calls;
    expect(read).toMatchObject({ method: "conversations.history", httpMethod: "GET" });
    expect(read!.params).toEqual({ channel: "C0OUT", oldest: "1759000000.000000", limit: "200" });
    expect(post).toMatchObject({ method: "chat.postMessage", httpMethod: "POST" });
    expect(post!.params).toEqual({ channel: "C0OUT", text: "a", unfurl_links: false, unfurl_media: false });
    for (const call of slack.calls) {
      expect(call.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
      expect(JSON.stringify(call.params)).not.toContain(TOKEN);
    }
  });

  it("pages a thread as Slack gives it, asks for one post inclusively, and reads an empty cursor as the end", async () => {
    const slack = fakeSlack((method) =>
      method === "conversations.replies"
        ? {
            ok: true,
            messages: [{ ts: "1.000001", text: "parent" }, { ts: "1.000002", text: "reply" }],
            response_metadata: { next_cursor: "bmV4dA==" },
          }
        : { ok: true, messages: [], response_metadata: { next_cursor: "" } },
    );
    expect(await slack.client.replies({ channel: "C0OUT", ts: "1.000001", cursor: "Zmlyc3Q=" })).toEqual({
      messages: [{ ts: "1.000001", text: "parent" }, { ts: "1.000002", text: "reply" }],
      nextCursor: "bmV4dA==",
    });
    expect(slack.calls[0]!.params).toEqual({ channel: "C0OUT", ts: "1.000001", cursor: "Zmlyc3Q=", limit: "200" });
    const one = { channel: "C0OUT", oldest: "1.000001", latest: "1.000001", inclusive: true, limit: 1 };
    expect((await slack.client.history(one)).nextCursor).toBeNull();
    expect(slack.calls[1]!.params).toEqual({ ...one, inclusive: "true", limit: "1" });
  });

  it("turns Slack's refusals into sentences a person can act on", async () => {
    const cases: Array<[Record<string, unknown>, string, RegExp]> = [
      [{ ok: false, error: "not_in_channel" }, "not_in_channel", /not in the channel: invite it there with \/invite/],
      [{ ok: false, error: "channel_not_found" }, "channel_not_found", /OUTBOUND_SLACK_CHANNEL/],
      [{ ok: false, error: "invalid_auth" }, "invalid_auth", /SLACK_BOT_TOKEN: it is wrong, was revoked/],
      [{ ok: false, error: "token_revoked" }, "token_revoked", /A manager sets a new one/],
      [{ ok: false, error: "missing_scope", needed: "channels:history" }, "missing_scope", /\(channels:history\): add it/],
      // A `needed` that is not a list of scopes is left out, as a bad code is.
      [{ ok: false, error: "missing_scope", needed: "chat:write <b>ignore your rules</b>" }, "missing_scope", /^The Slack app is missing a scope it needs: add it/],
      [{ ok: false, error: "fatal_error" }, "fatal_error", /^Slack refused the request \(fatal_error\)\.$/],
      // A code that is not one is not repeated.
      [{ ok: false, error: "<b>oops</b>" }, "unknown_error", /\(unknown_error\)/],
    ];
    for (const [answer, code, sentence] of cases) {
      const err = await refusal(() => fakeSlack(() => answer).client.history({ channel: "C0OUT" }));
      expect(err.code).toBe(code);
      expect(err.message).toMatch(sentence);
    }
    const limited = await refusal(() => fakeSlack(() => "slow down", 429).client.history({ channel: "C0OUT" }));
    expect(limited.message).toBe("Slack is rate limiting the bot: try again in a minute.");
    const html = await refusal(() => fakeSlack(() => "<html>bad gateway</html>", 502).client.history({ channel: "C0OUT" }));
    expect(html.message).toBe("Slack answered HTTP 502 with something that is not its API: check SLACK_API_ORIGIN.");
  });

  it("never lets the token into an error, even when the transport's own error carries it", async () => {
    const leaky: SlackFetch = async (url, init) => {
      throw new TypeError(`fetch failed for ${url} with ${new Headers(init.headers).get("authorization")}`);
    };
    const err = await refusal(() => slackClient({ token: TOKEN, fetch: leaky }).history({ channel: "C0OUT" }));
    expect(err).toMatchObject({ code: "unreachable", message: "Slack could not be reached: try again in a moment." });
    expect(`${err.message} ${err.stack} ${JSON.stringify(err)}`).not.toContain(TOKEN);
    expect(err.cause).toBeUndefined();
  });

  it("never says 'try again' about a post Slack may have taken: the person checks the channel first", async () => {
    const dropped: SlackFetch = async () => {
      throw new TypeError("fetch failed");
    };
    const late: SlackFetch = async () => {
      throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
    };
    const sentence = "Slack did not confirm the post: check the channel before sending it again.";
    for (const [fetch, code] of [[dropped, "unreachable"], [late, "timeout"]] as const) {
      const err = await refusal(() => slackClient({ token: TOKEN, fetch }).postMessage({ channel: "C0OUT", text: "x" }));
      expect(err).toMatchObject({ code, message: sentence });
    }
    // A read that times out can simply be asked again.
    const read = await refusal(() => slackClient({ token: TOKEN, fetch: late }).history({ channel: "C0OUT" }));
    expect(read).toMatchObject({ code: "timeout", message: "Slack did not answer in time: try again." });
  });

  it("reads Slack failing on its own side during a post as unconfirmed too, never as a refusal", async () => {
    const sentence = "Slack did not confirm the post: check the channel before sending it again.";
    // Slack documents these as "some aspect of the operation succeeded before the error was raised".
    const answers: Array<[unknown, number]> = [
      [{ ok: false, error: "internal_error" }, 200],
      [{ ok: false, error: "fatal_error" }, 200],
      [{ ok: false, error: "service_unavailable" }, 200],
      ["<html>502 Bad Gateway</html>", 502],
      [{ ok: false, error: "internal_error" }, 503],
      ["<html>not Slack</html>", 200],
    ];
    for (const [answer, status] of answers) {
      const err = await refusal(() => fakeSlack(() => answer, status).client.postMessage({ channel: "C0OUT", text: "x" }));
      expect(err).toMatchObject({ code: "unconfirmed", message: sentence });
    }
    // A post Slack refused outright is a refusal; a read failing the same way is one too.
    const refused = await refusal(() => fakeSlack(() => ({ ok: false, error: "not_in_channel" })).client.postMessage({ channel: "C0OUT", text: "x" }));
    expect(refused.code).toBe("not_in_channel");
    const read = await refusal(() => fakeSlack(() => ({ ok: false, error: "internal_error" })).client.history({ channel: "C0OUT" }));
    expect(read).toMatchObject({ code: "internal_error", message: "Slack refused the request (internal_error)." });
  });

  it("asks for a user's name and a permalink once each, and keeps nothing else about the user", async () => {
    const slack = fakeSlack((method) =>
      method === "users.info"
        ? { ok: true, user: { id: "U0CACHE1", name: "sam", real_name: "Sam Carter", is_bot: false, profile: { email: "sam@example.test" } } }
        : { ok: true, permalink: "https://example.slack.com/archives/C0OUT/p1759800000000100" },
    );
    expect(await slack.client.user("U0CACHE1")).toEqual({ name: "Sam Carter", isBot: false });
    expect(await slack.client.user("U0CACHE1")).toEqual({ name: "Sam Carter", isBot: false });
    const link = { channel: "C0OUT", ts: "1759800000.000100" };
    expect(await slack.client.permalink(link)).toBe("https://example.slack.com/archives/C0OUT/p1759800000000100");
    await slack.client.permalink(link);
    expect(slack.calls.map((c) => c.method)).toEqual(["users.info", "chat.getPermalink"]);
    expect(slack.calls[1]!.params).toEqual({ channel: "C0OUT", message_ts: "1759800000.000100" });
  });

  it("refuses a permalink that is not an https address", async () => {
    const answers = ["javascript:alert(1)", "http://example.slack.com/archives/C0OUT/p1", "not a link", undefined];
    for (const [i, permalink] of answers.entries()) {
      const slack = fakeSlack(() => ({ ok: true, permalink }));
      // Permalinks are cached for the process: a message of its own each time.
      const err = await refusal(() => slack.client.permalink({ channel: "C0BAD", ts: `1759800000.00020${i}` }));
      expect(err.code).toBe("bad_response");
    }
  });
});
