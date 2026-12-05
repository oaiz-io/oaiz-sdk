export interface DtoListStorageBucketObjectsInput {
  continuationToken?: string | null;
  delimiter?: string | null;
  limit?: number | null;
  prefix?: string | null;
  startAfter?: string | null;
}
