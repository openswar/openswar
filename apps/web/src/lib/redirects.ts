// SPDX-License-Identifier: AGPL-3.0-or-later
// Where the browser may be sent around sign-in.

/**
 * Where to go after signing in: a path on this site only, so a crafted link cannot send
 * people elsewhere. Resolving it like the browser would catches tricks such as "/\t/x".
 */
export function safeNext(next: string | null): string {
  if (!next) return "/";
  try {
    const url = new URL(next, window.location.origin);
    // "/.//x" resolves to the path "//x", which the router would read as another host.
    if (url.origin !== window.location.origin || /^\/[/\\]/.test(url.pathname)) return "/";
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return "/";
  }
}

/** True for absolute http(s) URLs, so a provider cannot send the browser to `javascript:`. */
export function isWebUrl(url: unknown): url is string {
  try {
    return typeof url === "string" && ["https:", "http:"].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}
