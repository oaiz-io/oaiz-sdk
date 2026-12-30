export const DtoWorkflowRunMovePreviewResult = {
  CanMove: "canMove",
  Stays: "stays",
} as const;
export type DtoWorkflowRunMovePreviewResult = (typeof DtoWorkflowRunMovePreviewResult)[keyof typeof DtoWorkflowRunMovePreviewResult];
