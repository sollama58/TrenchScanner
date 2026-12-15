// Dumps the trainer's feature lists from the repo's TypeScript source (read only).
import * as F from "/home/user/TrenchScanner/packages/core/src/curation/features.ts";
const out = {
  CANDIDATE_FEATURE_NAMES: F.CANDIDATE_FEATURE_NAMES,
  LEARNER_FEATURE_NAMES: F.LEARNER_FEATURE_NAMES,
  MARKET_LEARNER_FEATURE_NAMES: F.MARKET_LEARNER_FEATURE_NAMES,
  RETIRED: [...F.RETIRED_LEARNER_INPUTS],
  SAFETY_FEATURES: F.SAFETY_FEATURES,
};
console.log(JSON.stringify(out));
