import type * as models from "./index";

export interface DtoHumanWorkTaskList {
  hasMore: boolean;
  items: models.DtoHumanWorkTaskSummary[] | null;
  nextCursor: string | null;
  totalCount: number;
}
