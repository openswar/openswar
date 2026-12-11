// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { dnsRecordName, providerSlug, redirectUri } from "./sso";

describe("sso helpers", () => {
  it("makes provider ids from domains", () => {
    expect(providerSlug("Corp.Example.com", [])).toBe("corp-example-com");
    expect(providerSlug("corp.example.com", ["corp-example-com"])).toBe("corp-example-com-2");
    expect(providerSlug("…", [])).toBe("sso");
  });

  it("derives the redirect URI from the metadata URL", () => {
    expect(
      redirectUri("https://swar.example/api/auth/sso/saml2/sp/metadata?providerId=corp", "corp"),
    ).toBe("https://swar.example/api/auth/sso/callback/corp");
  });

  it("names the DNS record", () => {
    expect(dnsRecordName("corp", "corp.example")).toBe("_swar-sso-corp.corp.example");
  });
});
