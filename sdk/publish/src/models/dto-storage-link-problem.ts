export const DtoStorageLinkProblem = {
  Duplicate: "duplicate",
  Failed: "failed",
  Unavailable: "unavailable",
} as const;
export type DtoStorageLinkProblem = (typeof DtoStorageLinkProblem)[keyof typeof DtoStorageLinkProblem];
