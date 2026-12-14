import type * as models from "./index";

export interface DtoResourceAccessChangePreviewChange {
  capability?: models.DtoResourceAccessChangeCapability | null;
  currentCapability?: string | null;
  currentEventTypes?: string[] | null;
  currentIntegrationScope?: models.DtoResourceAccessIntegrationScope | null;
  currentNamespaceScope?: models.DtoIntegrationNamespaceScope | null;
  currentNamespaces?: models.DtoIntegrationGrantNamespace[] | null;
  currentRunLogs?: boolean | null;
  eventTypes?: string[] | null;
  impact?: models.DtoAccessReductionImpact | null;
  impactError?: models.DtoResourceAccessItemError | null;
  itemId: string;
  itemKind: models.DtoResourceAccessItemKind;
  namespaceScope?: models.DtoIntegrationNamespaceScope | null;
  namespaces?: models.DtoIntegrationGrantNamespace[] | null;
  proposedIntegrationScope?: models.DtoResourceAccessIntegrationScope | null;
  runLogs?: boolean | null;
  shareWarning?: models.DtoWorkflowShareWarning | null;
  shareWarningError?: models.DtoResourceAccessItemError | null;
  subjectId: string;
  subjectKind: models.DtoResourceAccessChangeSubjectKind;
  subjectName?: string | null;
}
