import type * as models from "./index";

export interface DtoStorageBucketSummary {
  createdAt: string;
  effectiveCapability: models.DtoWorkflowCapability;
  id: string;
  name: string;
}
