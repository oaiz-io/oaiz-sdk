export const DtoChatTurnSaveError = {
  ChatAnswerSaveFailed: "chat-answer-save-failed",
  ChatTurnSaveUnconfirmed: "chat-turn-save-unconfirmed",
} as const;
export type DtoChatTurnSaveError = (typeof DtoChatTurnSaveError)[keyof typeof DtoChatTurnSaveError];
