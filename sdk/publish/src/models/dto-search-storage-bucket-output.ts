import type * as models from "./index";

export interface DtoSearchStorageBucketOutput {
  hits: models.DtoStorageBucketSearchHit[] | null;
}
