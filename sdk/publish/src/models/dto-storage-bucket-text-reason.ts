export const DtoStorageBucketTextReason = {
  Encrypted: "encrypted",
  Interrupted: "interrupted",
  Malformed: "malformed",
  Memory: "memory",
  OcrFailed: "ocr_failed",
  OcrPartial: "ocr_partial",
  OcrPending: "ocr_pending",
  OcrUnavailable: "ocr_unavailable",
  OutputTooLarge: "output_too_large",
  Timeout: "timeout",
  Unsupported: "unsupported",
} as const;
export type DtoStorageBucketTextReason = (typeof DtoStorageBucketTextReason)[keyof typeof DtoStorageBucketTextReason];
