import type * as models from "./index";

export interface DtoWorkflowRunMovePreviewRequest {
  allOpenRuns?: boolean | null;
  sendBack?: boolean | null;
  stepMapping?: models.DtoWorkflowRunStepMapping[] | null;
  workflowTraceIds?: string[] | null;
}
