import type * as models from "./index";

export interface DtoPlanArtifact {
  allowedExecutionTools?: models.DtoRequestToolAccessToolInput[];
  artifactId?: string;
  currentTodoId?: string;
  executionRunId?: string;
  executionStatus?: models.DtoPlanExecutionStatus;
  markdown: string;
  title: string;
  todos?: models.DtoPlanTodo[];
  toolAccessRequests?: models.DtoRequestToolAccessToolInput[];
  updatedAt: string;
}
