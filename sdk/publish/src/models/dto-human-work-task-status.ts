export const DtoHumanWorkTaskStatus = {
  Cancelled: "cancelled",
  Done: "done",
  Open: "open",
} as const;
export type DtoHumanWorkTaskStatus = (typeof DtoHumanWorkTaskStatus)[keyof typeof DtoHumanWorkTaskStatus];
