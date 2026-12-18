export const DtoLibrarySearchItemKind = {
  App: "app",
  Bucket: "bucket",
  Database: "database",
  Form: "form",
  Knowledge: "knowledge",
  Workflow: "workflow",
} as const;
export type DtoLibrarySearchItemKind = (typeof DtoLibrarySearchItemKind)[keyof typeof DtoLibrarySearchItemKind];
