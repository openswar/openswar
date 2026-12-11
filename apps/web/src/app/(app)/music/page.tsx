// SPDX-License-Identifier: AGPL-3.0-or-later
import { FeaturePage, featureMetadata } from "@/components/feature-page";

export const generateMetadata = () => featureMetadata("music");

export default function Page() {
  return <FeaturePage page="music" />;
}
