// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { type AuditEvent, inGroup, summarize } from "../src/components/workspace/audit-log";

const event = (action: string, metadata: Record<string, unknown> = {}): AuditEvent => ({
  id: "e",
  created_at: "2026-12-05T00:00:00Z",
  action,
  actor: { type: "user", id: "u", label: "a@example.com" },
  target: null,
  metadata,
  ip: null,
});

describe("audit log view", () => {
  it("groups related actions", () => {
    expect(inGroup("invitation.created", "member")).toBe(true);
    expect(inGroup("single_use_token.created", "api_key")).toBe(true);
    expect(inGroup("auth.sign_in_failed", "auth")).toBe(true);
    expect(inGroup("history.deleted", "auth")).toBe(false);
    expect(inGroup("anything", "all")).toBe(true);
  });

  it("summarizes metadata", () => {
    expect(summarize(event("api_key.created", { name: "CI", scopes: ["audio", "usage"] }))).toBe(
      "CI · audio, usage",
    );
    expect(
      summarize(
        event("member.role_updated", { email: "r@x.in", previous_role: "member", role: "admin" }),
      ),
    ).toBe("r@x.in member → admin");
    expect(summarize(event("audit_log.exported", { format: "csv" }))).toBe("CSV");
    expect(summarize(event("history.deleted"))).toBe("");
  });
});
