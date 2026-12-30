export interface DtoFormAnswerFieldError {
  code: string;
  instance?: number;
  key: string;
  limit?: Record<string, unknown> | null;
  limitMax?: number;
  ruleKey?: string;
}
