import type * as models from "./index";

export interface DtoStorageDatabaseRows {
  count?: number;
  keys?: string[];
  linkProblems?: Record<string, models.DtoStorageLinkProblem>;
  rows: Record<string, unknown>[] | null;
}
