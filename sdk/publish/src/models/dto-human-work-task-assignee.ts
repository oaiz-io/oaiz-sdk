import type * as models from "./index";

export interface DtoHumanWorkTaskAssignee {
  subjectId: string | null;
  subjectKind: models.DtoHumanWorkSubjectKind;
}
