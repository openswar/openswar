// SPDX-License-Identifier: Apache-2.0

/** An RFC 9457 problem returned by the API, or a transport failure (status 0). */
export class SwarError extends Error {
  override readonly name = "SwarError";

  constructor(
    readonly status: number,
    readonly title: string,
    readonly detail?: string,
    readonly type: string = "about:blank",
    /** Field-level validation errors, when the API reports them. */
    readonly errors?: unknown,
    options?: { cause?: unknown },
  ) {
    super(detail ? `${title}: ${detail}` : title, options);
  }

  /** Builds an error from a failed response, reading its problem+json body if present. */
  static async fromResponse(res: Response): Promise<SwarError> {
    let body: Record<string, unknown> = {};
    try {
      body = (await res.json()) as Record<string, unknown>;
    } catch {
      // Not JSON: fall back to the status text.
    }
    const str = (v: unknown) => (typeof v === "string" ? v : undefined);
    return new SwarError(
      res.status,
      str(body.title) ?? (res.statusText || `HTTP ${res.status}`),
      str(body.detail) ?? str(body.message),
      str(body.type),
      body.errors,
    );
  }
}
