// SPDX-License-Identifier: Apache-2.0
import { cn } from "../lib/cn";

const ring =
  "inline-block size-4 animate-spin rounded-full border-2 border-current border-r-transparent";

/** A spinner; with a label it is announced as a status, otherwise it is decorative. */
export function Spinner({ className, label }: { className?: string; label?: string }) {
  if (label) {
    return <span role="status" aria-label={label} className={cn(ring, className)} />;
  }
  return <span aria-hidden className={cn(ring, className)} />;
}
