import type * as models from "./index";

export interface DtoWorkflowRunMoveRequest {
  requestUuid: string;
  runs: models.DtoWorkflowRunMoveRunInput[];
  stepMapping?: models.DtoWorkflowRunStepMapping[] | null;
  targetJobId?: string | null;
  targetWorkflowVersionId: string;
}
