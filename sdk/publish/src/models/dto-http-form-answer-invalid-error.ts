import type * as models from "./index";

export interface DtoHttpFormAnswerInvalidError {
  committedSavePhase?: string;
  fieldErrors: models.DtoFormAnswerFieldError[];
  hints?: string[];
  message: string;
  slug?: string;
  uuids?: string[];
}
