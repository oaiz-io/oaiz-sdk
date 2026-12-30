import type * as models from "./index";

export interface DtoHumanWorkTaskDetail {
  actionExecutionUuid: string;
  answerFields: Record<string, models.DtoHumanWorkTaskAnswerField> | null;
  answeredAt?: string;
  answeredByAppId?: string;
  answeredByUserId?: string;
  answers?: Record<string, unknown>;
  assignee: models.DtoHumanWorkTaskAssignee;
  createdAt: string;
  eventProperties?: Record<string, unknown>;
  expiresAt?: string;
  instructions: string;
  jobName: string;
  outcome?: string;
  outcomes: string[] | null;
  permissions: models.DtoHumanWorkTaskPermissions;
  revision: number;
  status: models.DtoHumanWorkTaskStatus;
  takenByUserId?: string;
  timeoutOutcome?: string;
  uuid: string;
  workflowId?: string;
  workflowName: string;
  workflowTraceId: string;
}
