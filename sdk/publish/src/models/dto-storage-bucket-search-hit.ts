import type * as models from "./index";

export interface DtoStorageBucketSearchHit {
  bucketId: string;
  etag: string;
  highlights: models.DtoStorageBucketSearchHighlight[] | null;
  label: string;
  objectId: string;
  path: string;
  sha256: string;
  snippet: string;
  source: string;
  unit: number;
}
