import type * as models from "./index";

export interface DtoWorkflowRunMovePreviewRun {
  approvalId?: string;
  awaitedEventTypes?: string[];
  continueJobId?: string;
  delayId?: string;
  eventWaitId?: string;
  humanWorkTaskId?: string;
  initiationOrigin?: models.DtoExecutionInitiationOrigin;
  reason?: models.DtoWorkflowRunMoveReason;
  result: models.DtoWorkflowRunMovePreviewResult;
  sendBackSteps?: models.DtoWorkflowRunSendBackStep[];
  sourceVersion?: models.DtoWorkflowOpenRunsVersion;
  startedAt?: string;
  waitingJobId?: string;
  waitsUntil?: string;
  workflowTraceId: string;
}
