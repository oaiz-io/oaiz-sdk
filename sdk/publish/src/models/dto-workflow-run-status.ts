export const DtoWorkflowRunStatus = {
  AwaitingApproval: "awaiting-approval",
  AwaitingDelay: "awaiting-delay",
  AwaitingHumanWork: "awaiting-human-work",
  Failure: "failure",
  NotTriggered: "not-triggered",
  Running: "running",
  Success: "success",
} as const;
export type DtoWorkflowRunStatus = (typeof DtoWorkflowRunStatus)[keyof typeof DtoWorkflowRunStatus];
