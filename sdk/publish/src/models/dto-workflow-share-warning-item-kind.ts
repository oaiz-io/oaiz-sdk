export const DtoWorkflowShareWarningItemKind = {
  Bucket: "bucket",
  Connection: "connection",
  Database: "database",
  Definition: "definition",
  Document: "document",
  Folder: "folder",
  Form: "form",
} as const;
export type DtoWorkflowShareWarningItemKind = (typeof DtoWorkflowShareWarningItemKind)[keyof typeof DtoWorkflowShareWarningItemKind];
