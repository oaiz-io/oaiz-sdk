import type * as models from "./index";

export interface DtoWorkflowShareWarning {
  fingerprint?: string | null;
  hiddenItems?: number | null;
  items?: models.DtoWorkflowShareWarningItem[] | null;
}
