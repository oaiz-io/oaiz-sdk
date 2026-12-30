import type * as models from "./index";

export interface DtoWorkflowRunMovePreview {
  runs: models.DtoWorkflowRunMovePreviewRun[] | null;
  targetVersion: models.DtoWorkflowOpenRunsVersion;
  totalRuns: number;
}
