import type * as models from "./index";

export interface DtoWorkflowToolConfigSnippet {
  allowedIntegrations?: models.DtoWorkflowToolIntegrationRef[];
  allowedTools?: string[];
  integrationTools?: models.DtoAgentIntegrationToolDTO[];
  publishEventTypes?: models.DtoPublishEventTypeDTO[];
  storageBuckets?: models.DtoStorageBucketBindingDTO[];
  storageTools?: models.DtoStorageToolDTO[];
  tools?: models.DtoAgentToolDTO[];
}
