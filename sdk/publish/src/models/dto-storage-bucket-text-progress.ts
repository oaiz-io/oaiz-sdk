export const DtoStorageBucketTextProgress = {
  OcrPartial: "ocr_partial",
  OcrPending: "ocr_pending",
} as const;
export type DtoStorageBucketTextProgress = (typeof DtoStorageBucketTextProgress)[keyof typeof DtoStorageBucketTextProgress];
