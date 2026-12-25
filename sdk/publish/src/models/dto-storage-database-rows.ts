export interface DtoStorageDatabaseRows {
  count?: number;
  keys?: string[];
  rows: Record<string, unknown>[] | null;
}
