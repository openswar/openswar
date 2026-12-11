// SPDX-License-Identifier: AGPL-3.0-or-later
import { proxy } from "@/lib/api-proxy";

export const dynamic = "force-dynamic";
// HEAD and OPTIONS are part of resumable uploads (tus): where an upload is up to, and what
// the server supports.
export {
  proxy as DELETE,
  proxy as GET,
  proxy as HEAD,
  proxy as OPTIONS,
  proxy as PATCH,
  proxy as POST,
  proxy as PUT,
};
