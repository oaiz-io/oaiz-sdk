export const DtoWorkflowEdgeKind = {
  Failure: "failure",
  Output: "output",
} as const;
export type DtoWorkflowEdgeKind = (typeof DtoWorkflowEdgeKind)[keyof typeof DtoWorkflowEdgeKind];
