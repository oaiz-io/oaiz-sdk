import type * as models from "./index";

export interface DtoActionExecutionLogMetadata {
  artifactCount: number;
  completedAt?: string;
  executionDurationMs?: number;
  initiationOrigin?: models.DtoExecutionInitiationOrigin;
  jobName: string;
  jobUuid: string;
  movedAt?: string;
  movedByAppId?: string;
  movedByUserId?: string;
  movedToJobId?: string;
  movedToWorkflowVersionId?: string;
  movedToWorkflowVersionNumber?: number;
  organisationUuid: string;
  publishedEvents: models.DtoEventMinimalMetadata[] | null;
  sourceExecutionUuid?: string;
  status: models.DtoExecutionStatus;
  testRunUuid?: string;
  totalCost?: string | null;
  totalCostCurrency?: string;
  triggeredAt: string | null;
  triggeringEvent: models.DtoEventMinimalMetadata | null;
  updatedAt: string | null;
  uuid: string;
  workflowTraceId?: string;
  workflowVersionId?: string;
  workflowVersionNumber?: number;
  workflows: models.DtoWorkflowMinimalMetadata[] | null;
}
