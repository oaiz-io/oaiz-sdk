import type * as models from "./index";

export interface DtoStorageBucketObjectText {
  object: models.DtoStorageBucketObject;
  textReason?: models.DtoStorageBucketTextReason;
  unitKind?: string;
  units: models.DtoStorageBucketObjectTextUnit[] | null;
}
