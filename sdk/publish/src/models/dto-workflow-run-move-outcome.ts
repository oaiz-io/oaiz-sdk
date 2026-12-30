export const DtoWorkflowRunMoveOutcome = {
  Moved: "moved",
  Stayed: "stayed",
} as const;
export type DtoWorkflowRunMoveOutcome = (typeof DtoWorkflowRunMoveOutcome)[keyof typeof DtoWorkflowRunMoveOutcome];
