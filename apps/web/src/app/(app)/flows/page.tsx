// SPDX-License-Identifier: AGPL-3.0-or-later
import { FeaturePage, featureMetadata } from "@/components/feature-page";

export const generateMetadata = () => featureMetadata("flows");

export default function Page() {
  return <FeaturePage page="flows" />;
}
