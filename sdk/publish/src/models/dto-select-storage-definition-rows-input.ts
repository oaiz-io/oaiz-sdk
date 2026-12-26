import type * as models from "./index";

export interface DtoSelectStorageDefinitionRowsInput {
  count?: models.DtoStorageRowCount | null;
  filters?: models.DtoStorageRowFilter[] | null;
  keys?: string[] | null;
  limit?: number | null;
  offset?: number | null;
  order?: models.DtoStorageRowOrder[] | null;
  search?: string | null;
  select?: string | null;
  single?: boolean | null;
}
