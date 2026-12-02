import type * as models from "./index";

export interface DtoSavedJobAccountAccess {
  accountUuid: string;
  blockedNeedReasons?: models.DtoJobAccountBlockedNeedReason[];
  blockedNeeds: boolean;
  branchId?: string;
  jobName: string;
  jobUuid: string;
  needsAccess: boolean;
  reasons?: models.DtoJobAccountAccessNeedReason[];
  workflowUuid: string;
}
