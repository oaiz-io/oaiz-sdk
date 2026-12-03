import type * as models from "./index";

export interface DtoActionOutput {
  config: Record<string, unknown> | null;
  failureEventConfig?: models.DtoFailureEventConfig;
  outputEventConfig?: models.DtoOutputEventConfig;
  type: models.DtoActionType;
}
