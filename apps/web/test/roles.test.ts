// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { chosenOf, toPermission, validRoleName } from "../src/lib/roles";

describe("role helpers", () => {
  it("validates names against format, built-ins and existing roles", () => {
    expect(validRoleName(" key-manager ", [])).toBe("key-manager");
    expect(validRoleName("Key Manager", [])).toBeNull();
    expect(validRoleName("a", [])).toBeNull();
    expect(validRoleName("admin", [])).toBeNull();
    expect(validRoleName("auditor", ["auditor"])).toBeNull();
  });

  it("converts between permission maps and chosen keys", () => {
    const map = { apiKey: ["manage"], auditLog: ["read"] };
    expect(toPermission(chosenOf(map))).toEqual(map);
    expect(toPermission(new Set())).toEqual({});
  });
});
