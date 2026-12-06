import type * as models from "./index";

export interface DtoStorageBucketObject {
  bucketId: string;
  contentType: string;
  crc32c: number;
  createdAt: string;
  createdBy: string;
  etag: string;
  md5: string;
  objectId: string;
  path: string;
  sha256: string;
  size: number;
  textReason?: models.DtoStorageBucketTextProgress;
  textStatus: string;
  unitCount: number | null;
}
