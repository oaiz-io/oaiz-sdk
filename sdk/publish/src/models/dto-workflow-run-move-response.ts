import type * as models from "./index";

export interface DtoWorkflowRunMoveResponse {
  runs: models.DtoWorkflowRunMoveRunResult[] | null;
  targetVersion: models.DtoWorkflowOpenRunsVersion;
}
