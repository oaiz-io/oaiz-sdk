import type * as models from "./index";

export interface DtoHumanWorkTaskAnswerField {
  description?: string;
  enum?: string[];
  required: boolean;
  type: models.DtoAISchemaType;
}
