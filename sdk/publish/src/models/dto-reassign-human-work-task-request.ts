import type * as models from "./index";

export interface DtoReassignHumanWorkTaskRequest {
  revision: number;
  subjectId: string;
  subjectKind: models.DtoHumanWorkSubjectKind;
}
