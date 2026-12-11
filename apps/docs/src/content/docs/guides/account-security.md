---

title: Account security
description: Two-step sign-in, passkeys, sessions, and single sign-on for workspaces.
---

Open **Settings → Security** in the web app to protect your account and see where you are signed in. The section appears only on servers with accounts; local single-user mode has nothing to sign in to.

## Two-step sign-in

With two-step sign-in on, OpenSwar asks for a 6-digit code from an authenticator app after your password. Any app that supports TOTP (RFC 6238) works, for example Aegis, 2FAS or a password manager.

1. Choose **Turn on** and enter your password.
2. Scan the QR code with your app, or type the key shown under it.
3. Enter the code the app shows to confirm.
4. Save the ten backup codes. Each one signs you in once if you lose your app.

At sign-in, tick **Don't ask again on this device for 30 days** to skip the code on a browser you trust. **New backup codes** replaces all your old codes, and **Turn off** goes back to password-only sign-in. Both ask for your password.

## Passkeys

A passkey signs you in with your fingerprint, face or device PIN instead of a password. Choose **Add a passkey** under **Passkeys** and follow your browser's prompt; the passkey is named after the browser and system you added it from. On the sign-in page, choose **Sign in with a passkey**. Passkeys marked **Synced** are backed up by your password manager or platform and work on your other devices too. **Remove** deletes one; it stops working at once.

Adding a passkey needs a recent sign-in (within the last day). Passkey sign-in skips the two-step code, because the passkey already proves both that you have the device and that you unlocked it.

## Sessions

**Where you're signed in** lists every session with its browser, address and last activity. **Sign out** ends one session at once; **Sign out everywhere else** ends all but the browser you are using. Turning two-step sign-in on or off also starts a fresh session.

## For operators and integrators

Two-step sign-in and session management come from the Better Auth endpoints under `/api/auth`:

| Endpoint                                                                                | Purpose                                                                        |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `POST /api/auth/two-factor/enable` `{password}`                                         | Returns `totpURI` and `backupCodes`; confirm with `verify-totp`                |
| `POST /api/auth/two-factor/verify-totp` `{code, trustDevice?}`                          | Confirms setup, or completes a sign-in that returned `twoFactorRedirect: true` |
| `POST /api/auth/two-factor/verify-backup-code` `{code, trustDevice?}`                   | Completes a sign-in with a backup code                                         |
| `POST /api/auth/two-factor/generate-backup-codes` `{password}`                          | Replaces the backup codes                                                      |
| `POST /api/auth/two-factor/disable` `{password}`                                        | Turns two-step sign-in off                                                     |
| `GET /api/auth/list-sessions`                                                           | The caller's active sessions                                                   |
| `POST /api/auth/revoke-session` `{token}`, `/revoke-other-sessions`, `/revoke-sessions` | Ends sessions                                                                  |

When an account has two-step sign-in, `POST /api/auth/sign-in/email` answers `{"twoFactorRedirect": true}` and sets a short-lived challenge cookie instead of a session; send the code to a verify endpoint with that cookie. API keys are unaffected. Changes are recorded in the [audit log](/api/audit-log/) as `auth.two_factor_*`, `auth.passkey_added`, `auth.passkey_removed` and `auth.*sessions_revoked`.

Passkeys belong to one domain, the relying party ID. It defaults to the host of `SWAR_PUBLIC_URL`; when the web app and API are on different hosts, set `SWAR_PASSKEY_RP_ID` to the web app's host or a shared parent domain, and list the web app's origin in `SWAR_TRUSTED_ORIGINS`. Browsers allow passkeys only on HTTPS sites and on `localhost`.

## Single sign-on for a workspace

Workspace owners and admins can let people sign in with the company's identity provider (any OpenID Connect provider: Okta, Microsoft Entra ID, Google Workspace, Keycloak, Authentik and others). Open **Workspace → Single sign-on** and choose **Add provider**:

1. At your identity provider, create an OpenID Connect web app. Register the **redirect URI** OpenSwar shows after you add the provider (`<SWAR_PUBLIC_URL>/api/auth/sso/callback/<provider>`).
2. In OpenSwar, enter the email domain (for example `example.com`), the issuer URL, the client ID and the client secret. OpenSwar reads the endpoints from the issuer's `/.well-known/openid-configuration`.
3. Choose **Set up domain**, add the DNS TXT record shown (`_swar-sso-<provider>.<domain>` with the token as its value), then choose **Verify domain**. Until the domain is verified the provider signs no one in, so nobody can claim a domain they don't control.

People then type their work email on the sign-in page and choose **Sign in with SSO**. The first time, OpenSwar creates their account and adds them to the workspace as members; people who arrive this way get no personal workspace. Existing accounts with the same email are linked only when the domain is verified.

For operators:

- Identity providers must be on public addresses. To use one on a private network (for example an internal Keycloak), add its origin to `SWAR_TRUSTED_ORIGINS`.
- The OIDC callback goes to `SWAR_PUBLIC_URL`. When browsers reach the API only through the web app, set `SWAR_PUBLIC_URL` to the web app's URL.
- The client secret is stored in the database with the provider. Provider changes are audited as `sso.provider_created`, `sso.provider_updated`, `sso.provider_deleted` and `sso.domain_verified`.
- The provider endpoints are Better Auth's: `POST /api/auth/sso/register` (with `organizationId`), `GET /api/auth/sso/providers`, `POST /api/auth/sso/request-domain-verification`, `POST /api/auth/sso/verify-domain`, `POST /api/auth/sso/delete-provider` and `POST /api/auth/sign-in/sso`.

SAML providers, SCIM provisioning and enforcing SSO for a domain are not available yet. The register endpoint does accept a `samlConfig`, but SAML sign-in has not been tested end to end against an identity provider, so treat it as unsupported. It also refuses providers that sign with SHA-1 or send assertions without `NotBefore`/`NotOnOrAfter` times, which some older identity providers still do.
