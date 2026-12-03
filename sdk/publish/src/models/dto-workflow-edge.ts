import type * as models from "./index";

export interface DtoWorkflowEdge {
  id: string;
  kind: models.DtoWorkflowEdgeKind;
  sourceJobUuid: string;
  targetJobUuid: string;
}
