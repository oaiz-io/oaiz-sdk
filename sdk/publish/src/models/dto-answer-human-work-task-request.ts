export interface DtoAnswerHumanWorkTaskRequest {
  answers?: Record<string, unknown> | null;
  outcome: string;
  revision: number;
}
