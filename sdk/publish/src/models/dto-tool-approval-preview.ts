import type * as models from "./index";

export interface DtoToolApprovalPreview {
  chatFolderCreate?: models.DtoChatFolderCreatePreview | null;
  libraryMove?: models.DtoLibraryMoveToolOutput | null;
  peopleAndTeamsChange?: models.DtoPeopleAndTeamsChangePreview | null;
  resourceAccessChange?: models.DtoResourceAccessChangePreview | null;
}
