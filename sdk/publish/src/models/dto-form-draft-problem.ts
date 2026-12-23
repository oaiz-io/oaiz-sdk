import type * as models from "./index";

export interface DtoFormDraftProblem {
  code: models.DtoFormDraftProblemCode;
  itemKey?: string;
  location: string;
  pageKey?: string;
  reason: string;
  referencedKey?: string;
  ruleKey?: string;
}
