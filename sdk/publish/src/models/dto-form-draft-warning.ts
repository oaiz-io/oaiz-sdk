import type * as models from "./index";

export interface DtoFormDraftWarning {
  code: models.DtoFormDraftWarningCode;
  itemKey?: string;
  kind: models.DtoFormDraftTextKind;
  language: string;
  location: string;
  messageCode?: string;
  optionValue?: string;
  pageKey?: string;
  partKey?: string;
  ruleKey?: string;
}
