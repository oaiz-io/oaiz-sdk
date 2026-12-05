import type * as models from "./index";

export interface DtoListStorageBucketObjectsOutput {
  commonPrefixes: string[] | null;
  isTruncated: boolean;
  items: models.DtoStorageBucketObject[] | null;
  nextContinuationToken?: string;
}
