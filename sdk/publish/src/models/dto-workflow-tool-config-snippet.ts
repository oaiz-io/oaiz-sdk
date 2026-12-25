import type * as models from "./index";

export interface DtoWorkflowToolConfigSnippet {
  allowedIntegrations?: models.DtoWorkflowToolIntegrationRef[];
  allowedTools?: string[];
  forms?: models.DtoFormToolBindingDTO[];
  integrationTools?: models.DtoAgentIntegrationToolDTO[];
  publishEventTypes?: models.DtoPublishEventTypeDTO[];
  storageBuckets?: models.DtoStorageBucketBindingDTO[];
  storageDefinitions?: models.DtoStorageToolDefinitionDTO[];
  storageTools?: models.DtoStorageToolDTO[];
  tools?: models.DtoAgentToolDTO[];
}
