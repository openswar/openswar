// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import {
  type ApiKey,
  allowedScopes,
  capsOf,
  draftOf,
  hasCaps,
  ownerOf,
  parseCap,
  SCOPES,
} from "../src/components/developers/shared";
import { inGroup } from "../src/components/workspace/audit-log";

const key = (over: Partial<ApiKey>): ApiKey => ({
  id: "k",
  name: "k",
  prefix: "swar_sk_ab",
  scopes: ["audio"],
  created_at: "2026-12-06T00:00:00Z",
  last_used_at: null,
  expires_at: null,
  service_account_id: null,
  created_by: { id: "u1", email: "ravi@example.com" },
  status: "active",
  limits: { requests_per_minute: null, tts_characters: null, stt_seconds: null },
  ...over,
});

const accounts = [
  {
    id: "sa_1",
    name: "CI",
    description: null,
    scopes: ["audio", "usage"],
    enabled: true,
    key_count: 1,
  },
];

describe("service accounts", () => {
  it("limits key scopes to the account's", () => {
    expect(allowedScopes(null)).toEqual([...SCOPES]);
    expect(allowedScopes({ scopes: ["*"] })).toEqual([...SCOPES]);
    expect(allowedScopes({ scopes: ["usage", "audio"] })).toEqual(["audio", "usage"]);
  });

  it("names who a key acts for", () => {
    expect(ownerOf(key({}), accounts)).toBe("ravi@example.com");
    expect(ownerOf(key({ service_account_id: "sa_1" }), accounts)).toBe("CI");
    expect(ownerOf(key({ created_by: null }), accounts)).toBeNull();
  });

  it("groups service account events with keys in the audit log", () => {
    expect(inGroup("service_account.disabled", "api_key")).toBe(true);
    expect(inGroup("service_account.disabled", "member")).toBe(false);
  });
});

describe("key caps", () => {
  it("parses caps from the form", () => {
    expect(parseCap("")).toBeNull();
    expect(parseCap(" 10,000 ")).toBe(10000);
    expect(parseCap("0")).toBeUndefined();
    expect(parseCap("1.5")).toBeUndefined();
    expect(parseCap("-3")).toBeUndefined();
    expect(capsOf({ requests_per_minute: "30", tts_characters: "", stt_seconds: "" })).toEqual({
      requests_per_minute: 30,
      tts_characters: null,
      stt_seconds: null,
    });
    expect(capsOf({ requests_per_minute: "x", tts_characters: "", stt_seconds: "" })).toBeNull();
    expect(hasCaps(capsOf(draftOf(null)))).toBe(false);
    expect(draftOf({ requests_per_minute: 5, tts_characters: null, stt_seconds: 60 })).toEqual({
      requests_per_minute: "5",
      tts_characters: "",
      stt_seconds: "60",
    });
  });
});
