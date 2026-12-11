// SPDX-License-Identifier: AGPL-3.0-or-later
// Helpers for workspace single sign-on providers.

/** A provider id from the email domain ("corp.example.com" → "corp-example-com"), unique among `taken`. */
export function providerSlug(domain: string, taken: string[]): string {
  const base =
    domain
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40) || "sso";
  let slug = base;
  for (let n = 2; taken.includes(slug); n++) slug = `${base}-${n}`;
  return slug;
}

/** The OIDC redirect URI to register at the identity provider. */
export function redirectUri(spMetadataUrl: string, providerId: string): string {
  const base = spMetadataUrl.split("/sso/saml2/")[0] ?? "";
  return `${base}/sso/callback/${encodeURIComponent(providerId)}`;
}

/** The DNS TXT record that proves the workspace controls the provider's domain. */
export function dnsRecordName(providerId: string, domain: string): string {
  return `_swar-sso-${providerId}.${domain}`;
}
