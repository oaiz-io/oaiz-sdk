import type * as models from "./index";

export interface DtoLibraryMoveToolOutput {
  folderId: string;
  itemId: string;
  kind: models.DtoLibrarySearchItemKind;
  name: string;
  path: string[] | null;
}
