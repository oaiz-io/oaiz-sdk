import type * as models from "./index";

export interface DtoHumanWorkTaskSummary {
  actionExecutionUuid: string;
  answeredAt?: string;
  answeredByAppId?: string;
  answeredByUserId?: string;
  assignee: models.DtoHumanWorkTaskAssignee;
  createdAt: string;
  expiresAt?: string;
  instructions: string;
  jobName: string;
  outcome?: string;
  revision: number;
  status: models.DtoHumanWorkTaskStatus;
  takenByUserId?: string;
  timeoutOutcome?: string;
  uuid: string;
  workflowId?: string;
  workflowName: string;
  workflowTraceId: string;
}
