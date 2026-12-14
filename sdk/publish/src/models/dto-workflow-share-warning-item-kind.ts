export const DtoWorkflowShareWarningItemKind = {
  Bucket: "bucket",
  Connection: "connection",
  Database: "database",
  Document: "document",
  Folder: "folder",
} as const;
export type DtoWorkflowShareWarningItemKind = (typeof DtoWorkflowShareWarningItemKind)[keyof typeof DtoWorkflowShareWarningItemKind];
