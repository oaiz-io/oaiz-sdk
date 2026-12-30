export const DtoHumanWorkSubjectKind = {
  Team: "team",
  User: "user",
} as const;
export type DtoHumanWorkSubjectKind = (typeof DtoHumanWorkSubjectKind)[keyof typeof DtoHumanWorkSubjectKind];
