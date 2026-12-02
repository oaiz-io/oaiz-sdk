export const DtoJobAccountBlockedNeedReason = {
  IntegrationToolAccessInsufficient: "integration-tool-access-insufficient",
  IntegrationToolGrantRestricted: "integration-tool-grant-restricted",
} as const;
export type DtoJobAccountBlockedNeedReason = (typeof DtoJobAccountBlockedNeedReason)[keyof typeof DtoJobAccountBlockedNeedReason];
