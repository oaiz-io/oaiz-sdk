import type * as models from "./index";

export interface DtoToolApprovalPreview {
  chatFolderCreate?: models.DtoChatFolderCreatePreview | null;
  peopleAndTeamsChange?: models.DtoPeopleAndTeamsChangePreview | null;
  resourceAccessChange?: models.DtoResourceAccessChangePreview | null;
}
