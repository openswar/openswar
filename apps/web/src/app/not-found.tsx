// SPDX-License-Identifier: AGPL-3.0-or-later
import { Button, EmptyState, Page } from "@swar/ui";
import { CompassIcon } from "lucide-react";
import Link from "next/link";

export default function NotFound() {
  return (
    <Page className="flex min-h-dvh items-center">
      <EmptyState
        className="w-full"
        icon={CompassIcon}
        title="Page not found"
        description="This page does not exist or has moved."
        actions={
          <Button asChild>
            <Link href="/">Go home</Link>
          </Button>
        }
      />
    </Page>
  );
}
