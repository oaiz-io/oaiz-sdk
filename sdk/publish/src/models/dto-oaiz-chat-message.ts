import type * as models from "./index";

export interface DtoOaizChatMessage {
  clientMessageId?: string;
  data?: Record<string, unknown>;
  id: string;
  role: models.DtoOaizChatMessageRole;
  sender: string;
  sentAt: string;
  text: string;
}
