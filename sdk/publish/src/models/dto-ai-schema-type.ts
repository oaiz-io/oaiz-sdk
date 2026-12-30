export const DtoAISchemaType = {
  Bool: "bool",
  Date: "date",
  Dict: "dict",
  Float: "float",
  Int: "int",
  List: "list",
  String: "string",
} as const;
export type DtoAISchemaType = (typeof DtoAISchemaType)[keyof typeof DtoAISchemaType];
