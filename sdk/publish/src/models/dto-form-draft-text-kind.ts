export const DtoFormDraftTextKind = {
  Help: "help",
  Label: "label",
  Message: "message",
  Option: "option",
  PageTitle: "pageTitle",
  ReceiptPart: "receiptPart",
  ReceiptTitle: "receiptTitle",
  RuleMessage: "ruleMessage",
  ScaleMax: "scaleMax",
  ScaleMin: "scaleMin",
} as const;
export type DtoFormDraftTextKind = (typeof DtoFormDraftTextKind)[keyof typeof DtoFormDraftTextKind];
