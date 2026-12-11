// SPDX-License-Identifier: AGPL-3.0-or-later
import { FeaturePage, featureMetadata } from "@/components/feature-page";

export const generateMetadata = () => featureMetadata("voiceNew");

export default function Page() {
  return <FeaturePage page="voiceNew" />;
}
