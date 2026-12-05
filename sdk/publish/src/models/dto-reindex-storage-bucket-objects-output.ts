export interface DtoReindexStorageBucketObjectsOutput {
  continuationToken: string | null;
  reindexed: number;
  skipped: number;
}
