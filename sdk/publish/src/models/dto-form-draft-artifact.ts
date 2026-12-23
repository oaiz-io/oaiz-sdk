import type * as models from "./index";

export interface DtoFormDraftArtifact {
  branchId: string;
  branchTitle: string;
  builderPath: string;
  formId: string;
  kind: models.DtoFormKind;
  name: string;
  problemCount: number;
  problems?: models.DtoFormDraftProblem[];
  slug: string;
  versionId: string;
  versionNumber: number;
  warningCount: number;
  warnings?: models.DtoFormDraftWarning[];
}
