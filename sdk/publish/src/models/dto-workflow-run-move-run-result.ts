import type * as models from "./index";

export interface DtoWorkflowRunMoveRunResult {
  reason?: models.DtoWorkflowRunMoveReason;
  result: models.DtoWorkflowRunMoveOutcome;
  workflowTraceId: string;
}
