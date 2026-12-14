import type * as models from "./index";

export interface DtoWorkflowShareWarningItem {
  allTools?: boolean | null;
  everyNamespace?: boolean | null;
  hiddenNamespaces?: number | null;
  kind?: models.DtoWorkflowShareWarningItemKind | null;
  level: models.DtoWorkflowCapability;
  name?: string | null;
  namespaces?: models.DtoIntegrationGrantNamespace[] | null;
  tools?: string[] | null;
  uuid?: string | null;
}
