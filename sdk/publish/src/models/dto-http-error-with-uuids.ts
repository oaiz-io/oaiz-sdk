export interface DtoHttpErrorWithUUIDs {
  committedSavePhase?: string;
  hints?: string[];
  message: string;
  slug?: string;
  uuids?: string[];
}
