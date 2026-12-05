import type * as models from "./index";

export interface DtoStorageBucketObjectText {
  object: models.DtoStorageBucketObject;
  textReason?: string;
  unitKind?: string;
  units: models.DtoStorageBucketObjectTextUnit[] | null;
}
