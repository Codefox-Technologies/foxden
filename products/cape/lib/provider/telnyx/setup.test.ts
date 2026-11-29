import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { boundsPatch, describeHoldMedia, desiredHoldMedia, desiredOutboundProfile, HOLD_MEDIA_TTL_SECS, dailyLimitRaise, outboundPatch,
  outboundProfileProblems as problemsAt, planAgentConnectionPatch, planApply, planOutboundProfile as planAt, sha256, type OutboundProfile } from "./plan";
import { boundsFrom, DEFAULT_TELNYX_OUTBOUND_PROFILE as D, type OutboundProfileBounds } from "@/lib/outbound/provider-profile";
import { applyHoldMedia, checkHoldMedia } from "./apply";
import { telnyxApi } from "@/lib/driver/telnyx/api";
import { holdAudioWav, holdMediaDocument } from "@/lib/driver/telnyx/hold-audio";
import { startFakeTelnyx, type FakeRequest, type FakeTelnyx } from "@/lib/test/fake-telnyx";

/** DY C1: `scripts/telnyx-setup.ts --apply` (stage 6 B0: `./plan.ts`) decides what to write before writing anything. */
describe("telnyx-setup --apply", () => {
  const app = { friendly_name: "Cape", voice_url: "https://old.invalid/x", voice_fallback_url: "https://bins.invalid/cape-fallback" };
  it("refuses to write anything after a failed check", () => {
    expect(planApply(["TELNYX_ACCOUNT_SID"], app, { voice_url: "https://cape.invalid/api/voice/telnyx/incoming" }))
      .toEqual({ refused: "a check FAILed (TELNYX_ACCOUNT_SID). Fix it and re-run; nothing was changed" });
  });
  it("keeps the app's current fallback URL in the PATCH when it is not being changed", () => {
    expect(planApply([], app, { voice_url: "https://cape.invalid/api/voice/telnyx/incoming" })).toEqual({ patch: { friendly_name: "Cape",
      voice_url: "https://cape.invalid/api/voice/telnyx/incoming", voice_fallback_url: "https://bins.invalid/cape-fallback" } });
  });
  it("sends the new fallback URL when it is being set, and nothing when nothing drifted", () => {
    expect(planApply([], app, { voice_url: "https://cape.invalid/i", voice_fallback_url: "https://bins.invalid/new" })).toEqual({ patch: {
      friendly_name: "Cape", voice_url: "https://cape.invalid/i", voice_fallback_url: "https://bins.invalid/new" } });
    expect(planApply([], app, {})).toEqual({ patch: null });
  });
});

/** Review E1 B1: the agents' credential connection takes no SIP-URI calls from outside. */
describe("telnyx-setup --apply: the agents' credential connection", () => {
  const base = "https://cape.invalid";
  const ready = { webhook_event_url: `${base}/api/voice/telnyx/agent-join`, webhook_api_version: "texml", sip_uri_calling_preference: "disabled",
    outbound: { call_parking_enabled: true, outbound_voice_profile_id: "123" } };
  it("sends nothing when the connection is already as needed", () => {
    expect(planAgentConnectionPatch(ready, base)).toBeNull();
  });
  it("as the live connection read on 30 Sep (preference null): disables SIP-URI calling and sends the rest back unchanged", () => {
    expect(planAgentConnectionPatch({ ...ready, sip_uri_calling_preference: null }, base)).toEqual({ webhook_event_url: `${base}/api/voice/telnyx/agent-join`,
      webhook_api_version: "texml", sip_uri_calling_preference: "disabled", outbound: { call_parking_enabled: true, outbound_voice_profile_id: "123" } });
    expect(planAgentConnectionPatch({ ...ready, sip_uri_calling_preference: "internal" }, base)).toMatchObject({ sip_uri_calling_preference: "disabled" });
  });
});

/** Slice 6: outbound calling for external transfers — what `--apply` would do, decided read-only. */
describe("telnyx-setup --apply: the outbound voice profile", () => {
  /** The account's own "Default", as read live. */
  const fromLive = { id: "3058783740353316189", name: "Default", whitelisted_destinations: ["US", "CA"], concurrent_call_limit: null, daily_spend_limit: "",
    daily_spend_limit_enabled: false, max_destination_rate: null, enabled: true };
  // The default bounds (an install that never saved any), as every case below was written against.
  const outboundProfileProblems = (p: OutboundProfile) => problemsAt(p, D);
  const planOutboundProfile = (a: Record<string, unknown> | null, named: OutboundProfile[], attached: OutboundProfile | null) => planAt(a, named, attached, D);
  const ours = { id: "42", ...desiredOutboundProfile(D) };
  /** Review E7 B1's reproduction: the right countries are in it, every bound is set — and every bound is wide open. */
  const wideOpen = { id: "42", name: "Cape transfers", enabled: true, whitelisted_destinations: ["US", "ZA", "CU", "GB", "SO", "LV", "TN"],
    concurrent_call_limit: 5000, daily_spend_limit: "100000.00", daily_spend_limit_enabled: true, max_destination_rate: 25 };

  it("creates a narrow profile when the app has none and none is named ours: US, ZA, AE, GB, 3 concurrent, an enforced daily spend limit", () => {
    expect(planOutboundProfile({ channel_limit: null, outbound_voice_profile_id: null }, [], null)).toEqual({ action: "create", body: {
      name: "Cape transfers", traffic_type: "conversational", service_plan: "global", usage_payment_method: "rate-deck", enabled: true,
      whitelisted_destinations: ["US", "ZA", "AE", "GB"], concurrent_call_limit: 3, daily_spend_limit: "25.00", daily_spend_limit_enabled: true,
      max_destination_rate: 0.5, tags: ["cape"] } });
    expect(planOutboundProfile({ outbound_voice_profile_id: null }, [fromLive], null)).toMatchObject({ action: "create" });
    expect(outboundProfileProblems(ours)).toEqual({ blocking: [], wide: [] });
  });

  it("E7 B1: a profile wider than Cape's bounds is never ok — extra countries, and each limit above Cape's, are each named", () => {
    expect(outboundProfileProblems(wideOpen)).toEqual({ blocking: ["AE not in whitelisted_destinations"], wide: ["whitelisted_destinations has CU, SO, LV, TN (Cape's bound: US, ZA, AE, GB)",
      "concurrent_call_limit 5000 > 3", "daily_spend_limit 100000.00 > 25.00", "max_destination_rate 25 > 0.5"] });
    expect(outboundProfileProblems(fromLive)).toEqual({ blocking: ["ZA not in whitelisted_destinations", "AE not in whitelisted_destinations", "GB not in whitelisted_destinations"], wide: ["whitelisted_destinations has CA (Cape's bound: US, ZA, AE, GB)",
      "no concurrent_call_limit", "no daily spend limit", "no max_destination_rate"] });
    // A limit set but not enforced, a wildcard, a missing whitelist: not proven narrow, so wide.
    expect(outboundProfileProblems({ ...ours, daily_spend_limit_enabled: false }).wide).toEqual(["no daily spend limit"]);
    expect(outboundProfileProblems({ ...ours, whitelisted_destinations: ["*"] }).wide).toEqual(["whitelisted_destinations has * (Cape's bound: US, ZA, AE, GB)"]);
    expect(outboundProfileProblems({ id: "9", name: "Cape transfers" }).wide).toEqual(["whitelisted_destinations unknown", "no concurrent_call_limit",
      "no daily spend limit", "no max_destination_rate"]);
    // Narrower than Cape's is narrow: one country, one call, USD 2 a day, 10 c/min.
    expect(outboundProfileProblems({ ...ours, whitelisted_destinations: ["ZA"], concurrent_call_limit: 1, daily_spend_limit: "2.00", max_destination_rate: 0.1 }))
      .toEqual({ blocking: ["US not in whitelisted_destinations", "AE not in whitelisted_destinations", "GB not in whitelisted_destinations"], wide: [] });
  });

  it("E7 B1: an unattached \"Cape transfers\" is attached only once it carries Cape's bounds: one that differs is PATCHed to them first", () => {
    expect(planOutboundProfile({ outbound_voice_profile_id: null }, [fromLive, ours], null)).toEqual({ action: "attach", id: "42" });
    expect(planOutboundProfile({ outbound_voice_profile_id: null }, [wideOpen], null)).toEqual({ action: "update", id: "42", attach: true,
      patch: { name: "Cape transfers", whitelisted_destinations: ["US", "ZA", "AE", "GB"], concurrent_call_limit: 3, daily_spend_limit: "25.00",
        daily_spend_limit_enabled: true, max_destination_rate: 0.5 } });
    // 0099: Cape's own profile carries exactly the install's bounds, so a narrower bound is set to them too.
    expect(boundsPatch({ ...ours, concurrent_call_limit: 1, daily_spend_limit: "2.00", max_destination_rate: 9 }, D)).toEqual({ name: "Cape transfers",
      whitelisted_destinations: ["US", "ZA", "AE", "GB"], concurrent_call_limit: 3, daily_spend_limit: "25.00", daily_spend_limit_enabled: true, max_destination_rate: 0.5 });
    expect(boundsPatch(ours, D)).toBeNull();
    // The same countries in another order are the same bound.
    expect(boundsPatch({ ...ours, whitelisted_destinations: ["GB", "AE", "ZA", "US"] }, D)).toBeNull();
    // Only an exact name is ours; two of them is a question for the operator, not a guess.
    expect(planOutboundProfile({ outbound_voice_profile_id: null }, [{ ...ours, name: "Cape transfers (old)" }], null)).toMatchObject({ action: "create" });
    expect(planOutboundProfile({ outbound_voice_profile_id: null }, [ours, { ...ours, id: "43" }], null)).toEqual({ action: "refuse",
      reason: "2 profiles are named \"Cape transfers\" (42, 43); delete or rename all but one" });
  });

  it("E7 B1: another's attached profile is kept only when narrow and FAILs the check when wide (it may be shared); ours by name is set to Cape's bounds", () => {
    expect(planOutboundProfile({ outbound_voice_profile_id: "777" }, [ours], { ...ours, id: "777", name: "Spike calls" })).toEqual({ action: "keep", id: "777" });
    expect(planOutboundProfile({ outbound_voice_profile_id: "777" }, [], { ...ours, id: "777", name: "Spike calls", concurrent_call_limit: 1 })).toEqual({ action: "keep", id: "777" });
    expect(planOutboundProfile({ outbound_voice_profile_id: "42" }, [wideOpen], wideOpen)).toMatchObject({ action: "update", id: "42", attach: false });
    expect(planOutboundProfile({ outbound_voice_profile_id: "3058783740353316189" }, [], fromLive)).toEqual({ action: "refuse",
      reason: "the attached profile 3058783740353316189 (\"Default\") is wider than Cape's bounds; narrow it in Mission Control, or detach it so --apply attaches \"Cape transfers\"" });
  });

  it("D11 (stage 3d): the daily limit alone raised to the install's daily bound and no further; everything else carried back as it is", () => {
    const dailyRaise = (p: OutboundProfile) => dailyLimitRaise(p, D);
    const spike = { ...ours, id: "2888000000000000030", daily_spend_limit: "10.00" };
    // Below the bound is narrow, and (0099) a repair sets it to the bound, as it does every bound of Cape's own profile.
    expect(outboundProfileProblems(spike)).toEqual({ blocking: [], wide: [] });
    expect(planOutboundProfile({ outbound_voice_profile_id: spike.id }, [spike], spike)).toMatchObject({ action: "update", id: spike.id, patch: { daily_spend_limit: "25.00" } });
    expect(dailyRaise(spike)).toEqual({ have: "10.00", want: "25.00", patch: { name: "Cape transfers", whitelisted_destinations: ["US", "ZA", "AE", "GB"],
      concurrent_call_limit: 3, daily_spend_limit: "25.00", daily_spend_limit_enabled: true, max_destination_rate: 0.5 } });
    // A narrower bound elsewhere stays narrow.
    expect(dailyRaise({ ...spike, concurrent_call_limit: 1, whitelisted_destinations: ["ZA"] })?.patch).toMatchObject({ concurrent_call_limit: 1,
      whitelisted_destinations: ["ZA"], daily_spend_limit: "25.00" });
    // Nothing to raise at (or above: a repair narrows that) the bound; never another's profile; never one that is wide or not enforced.
    expect(dailyRaise(ours)).toBeNull();
    expect(dailyRaise(wideOpen)).toBeNull();
    expect(dailyRaise({ ...spike, name: "Spike calls" })).toBeNull();
    expect(dailyRaise({ ...spike, max_destination_rate: 9 })).toBeNull();
    expect(dailyRaise({ ...spike, daily_spend_limit_enabled: false })).toBeNull();
  });

  it("0099: the install's own bounds: the profile is built from them, and a profile is checked and set against them", () => {
    const kenya: OutboundProfileBounds = { countries: ["KE", "UG"], concurrentCalls: 10, dailySpendLimitUsd: 120.5, maxDestinationRate: 0.25 };
    expect(desiredOutboundProfile(kenya)).toMatchObject({ whitelisted_destinations: ["KE", "UG"], concurrent_call_limit: 10, daily_spend_limit: "120.50",
      daily_spend_limit_enabled: true, max_destination_rate: 0.25 });
    expect(planAt({ outbound_voice_profile_id: null }, [], null, kenya)).toMatchObject({ action: "create", body: { whitelisted_destinations: ["KE", "UG"] } });
    // Cape's default profile, under Kenya's bounds: missing countries block, extra countries and a dearer rate are wide, and a repair sets all of it.
    expect(problemsAt(ours, kenya)).toEqual({ blocking: ["KE not in whitelisted_destinations", "UG not in whitelisted_destinations"],
      wide: ["whitelisted_destinations has US, ZA, AE, GB (Cape's bound: KE, UG)", "max_destination_rate 0.5 > 0.25"] });
    expect(planAt({ outbound_voice_profile_id: "42" }, [], ours, kenya)).toEqual({ action: "update", id: "42", attach: false, patch: { name: "Cape transfers",
      whitelisted_destinations: ["KE", "UG"], concurrent_call_limit: 10, daily_spend_limit: "120.50", daily_spend_limit_enabled: true, max_destination_rate: 0.25 } });
    // Raised bounds: Cape's own profile is raised to them on repair; another's narrower profile is still only kept, never loosened.
    const raised = { ...D, concurrentCalls: 8, dailySpendLimitUsd: 60 };
    expect(problemsAt(ours, raised)).toEqual({ blocking: [], wide: [] });
    expect(planAt({ outbound_voice_profile_id: "42" }, [], ours, raised)).toMatchObject({ action: "update", patch: { concurrent_call_limit: 8, daily_spend_limit: "60.00" } });
    expect(planAt({ outbound_voice_profile_id: "777" }, [], { ...ours, id: "777", name: "Spike calls" }, raised)).toEqual({ action: "keep", id: "777" });
    expect(dailyLimitRaise({ ...ours, daily_spend_limit: "25.00" }, raised)).toMatchObject({ have: "25.00", want: "60.00" });
    // Once it carries them, nothing to do.
    expect(planAt({ outbound_voice_profile_id: "42" }, [], { id: "42", ...desiredOutboundProfile(kenya) }, kenya)).toEqual({ action: "keep", id: "42" });
  });

  it("0099: a stored value is read as bounds, and anything missing or out of range is the default's", () => {
    expect(boundsFrom(null)).toEqual(D);
    expect(boundsFrom({ countries: ["KE"], concurrentCalls: 10, dailySpendLimitUsd: 50, maxDestinationRate: 0.2 })).toEqual({ countries: ["KE"], concurrentCalls: 10,
      dailySpendLimitUsd: 50, maxDestinationRate: 0.2 });
    expect(boundsFrom({ countries: ["ke", "*"], concurrentCalls: 0, dailySpendLimitUsd: "50", maxDestinationRate: 99 })).toEqual(D);
    expect(boundsFrom({ countries: [] })).toEqual(D);
  });

  it("sends the app's whole outbound object back with the id set", () => {
    expect(outboundPatch({ channel_limit: 5, outbound_voice_profile_id: null }, "42")).toEqual({ outbound: { channel_limit: 5, outbound_voice_profile_id: "42" } });
  });
});

/** The hold music uploaded to Telnyx Media Storage (not a HoldUrl: `lib/driver/telnyx/hold-audio.ts`). */
describe("the Telnyx-hosted hold music", () => {
  it("the document plays the stored WAV by media name, looped as Cape's own document is", () => {
    expect(holdMediaDocument()).toBe(`<?xml version="1.0" encoding="UTF-8"?><Response><Play loop="900" mediaStorage="true">cape-hold.wav</Play></Response>`);
    expect(desiredHoldMedia().map(f => [f.name, f.contentType, f.bytes.length])).toEqual([["cape-hold.wav", "audio/wav", holdAudioWav().length],
      ["cape-hold.xml", "application/xml", Buffer.byteLength(holdMediaDocument())]]);
  });
});

describe("telnyx-setup: the hold media, against a fake Media Storage", () => {
  let fake: FakeTelnyx;
  /** What the fake stores: name → bytes, content type, expiry. */
  let store: Map<string, { bytes: Buffer; contentType: string; expiresAt: string }>;
  const now = new Date("2026-10-07T20:00:00Z");
  const far = "2046-09-25T07:34:54Z";
  const http = () => telnyxApi({ apiKey: "cape-test-key", base: fake.url, timeoutMs: 10_000 });
  const writes = () => fake.requests.filter(r => r.method !== "GET");
  const formOf = (r: FakeRequest) => new Response(new Uint8Array(r.raw), { headers: { "content-type": r.contentType ?? "" } }).formData();
  const [wav, xml] = desiredHoldMedia();
  const ttl = (r: FakeRequest) => formOf(r).then(f => f.get("ttl_secs"));
  async function save(name: string, r: FakeRequest) {
    const media = (await formOf(r)).get("media") as File;
    store.set(name, { bytes: Buffer.from(await media.arrayBuffer()), contentType: media.type, expiresAt: far });
    return { status: r.method === "POST" ? 201 : 200, json: { data: { media_name: name } } };
  }

  beforeAll(async () => { fake = await startFakeTelnyx(); });
  afterAll(async () => { await fake.close(); });
  beforeEach(() => {
    fake.reset();
    store = new Map();
    fake.on("GET", /^\/v2\/media\/([^/]+)\/download$/, (_r, m) => store.has(m[1]) ? { bytes: store.get(m[1])!.bytes } : { status: 404 });
    fake.on("GET", /^\/v2\/media\/([^/]+)$/, (_r, m) => {
      const f = store.get(m[1]);
      return f ? { json: { data: { media_name: m[1], content_type: f.contentType, expires_at: f.expiresAt } } } : { status: 404 };
    });
    fake.on("POST", /^\/v2\/media$/, async r => save(String((await formOf(r)).get("media_name")), r));
    fake.on("PUT", /^\/v2\/media\/([^/]+)$/, (r, m) => store.has(m[1]) ? save(m[1], r) : { status: 404 });
  });

  it("nothing there: the check is read-only and says both are absent; --apply POSTs the WAV, then the document, each for 20 years, and reads both back", async () => {
    const checks = await checkHoldMedia(http(), now);
    expect(checks.map(c => [c.file.name, c.state])).toEqual([["cape-hold.wav", "missing"], ["cape-hold.xml", "missing"]]);
    expect(writes()).toEqual([]);
    expect(fake.requests.every(r => r.authorization === "Bearer cape-test-key")).toBe(true);
    expect(describeHoldMedia(checks[0])).toBe(`SET   cape-hold.wav  (absent)  →  POST /v2/media: ${wav.bytes.length} bytes audio/wav sha256 ${sha256(wav.bytes).slice(0, 12)}`);

    const lines: string[] = [];
    await applyHoldMedia(http(), checks, l => lines.push(l), now);
    expect(writes().map(r => `${r.method} ${r.path}`)).toEqual(["POST /v2/media", "POST /v2/media"]);
    const forms = await Promise.all(writes().map(formOf));
    expect(forms.map(f => [f.get("media_name"), f.get("ttl_secs"), (f.get("media") as File).name])).toEqual([
      ["cape-hold.wav", String(HOLD_MEDIA_TTL_SECS), "cape-hold.wav"], ["cape-hold.xml", String(HOLD_MEDIA_TTL_SECS), "cape-hold.xml"]]);
    expect(store.get("cape-hold.wav")!.bytes.equals(Buffer.from(holdAudioWav()))).toBe(true);
    expect(store.get("cape-hold.xml")!.bytes.toString()).toBe(holdMediaDocument());
    expect(lines.slice(-2).map(l => l.slice(0, 20))).toEqual(["ok    cape-hold.wav ", "ok    cape-hold.xml "]);
  });

  it("Cape's bytes, a long way from expiry: ok, and --apply sends nothing", async () => {
    store.set("cape-hold.wav", { bytes: Buffer.from(wav.bytes), contentType: "audio/wav", expiresAt: far });
    store.set("cape-hold.xml", { bytes: Buffer.from(xml.bytes), contentType: "application/xml", expiresAt: far });
    const checks = await checkHoldMedia(http(), now);
    expect(checks.map(c => c.state)).toEqual(["ok", "ok"]);
    const lines: string[] = [];
    await applyHoldMedia(http(), checks, l => lines.push(l), now);
    expect(writes()).toEqual([]);
    expect(lines).toEqual(["hold media already as needed"]);
  });

  it("different bytes, or expiring within a year (the API's default TTL is two days): --apply PUTs Cape's bytes in place", async () => {
    store.set("cape-hold.wav", { bytes: Buffer.from(wav.bytes), contentType: "audio/wav", expiresAt: "2026-10-09T00:00:00Z" });
    store.set("cape-hold.xml", { bytes: Buffer.from(holdMediaDocument().replace("900", "1")), contentType: "application/xml", expiresAt: far });
    const checks = await checkHoldMedia(http(), now);
    expect(checks.map(c => c.state)).toEqual(["expiring", "differs"]);
    await applyHoldMedia(http(), checks, () => {}, now);
    expect(writes().map(r => `${r.method} ${r.path}`)).toEqual(["PUT /v2/media/cape-hold.wav", "PUT /v2/media/cape-hold.xml"]);
    expect(await Promise.all(writes().map(ttl))).toEqual([String(HOLD_MEDIA_TTL_SECS), String(HOLD_MEDIA_TTL_SECS)]);
    expect(store.get("cape-hold.xml")!.bytes.toString()).toBe(holdMediaDocument());
    expect((await checkHoldMedia(http(), now)).map(c => c.state)).toEqual(["ok", "ok"]);
  });

  it("an upload Telnyx takes but serves back different is a failure, not a success", async () => {
    fake.reset();
    fake.on("GET", /^\/v2\/media\/([^/]+)\/download$/, () => ({ bytes: new Uint8Array([1, 2, 3]) }));
    fake.on("GET", /^\/v2\/media\/([^/]+)$/, (_r, m) => ({ json: { data: { media_name: m[1], content_type: "audio/wav", expires_at: far } } }));
    fake.on("PUT", /^\/v2\/media\/([^/]+)$/, () => ({ json: { data: {} } }));
    const checks = await checkHoldMedia(http(), now);
    await expect(applyHoldMedia(http(), checks, () => {}, now)).rejects.toThrow("hold media read back wrong: cape-hold.wav differs, cape-hold.xml differs, leave CAPE_TELNYX_HOLD_MEDIA unset");
    // A refused upload stops at once, before the document that would name a missing WAV.
    fake.reset();
    fake.on("POST", /^\/v2\/media$/, () => ({ status: 422, json: { errors: [{ detail: "bad" }] } }));
    await expect(applyHoldMedia(http(), desiredHoldMedia().map(file => ({ file, want: sha256(file.bytes), state: "missing" as const })), () => {}, now))
      .rejects.toThrow(/^hold media POST \/v2\/media refused: HTTP 422/);
    expect(writes()).toHaveLength(1);
  });
});
