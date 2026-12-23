export const DtoFormKind = {
  Form: "form",
  Group: "group",
  Question: "question",
  ValueList: "value_list",
} as const;
export type DtoFormKind = (typeof DtoFormKind)[keyof typeof DtoFormKind];
