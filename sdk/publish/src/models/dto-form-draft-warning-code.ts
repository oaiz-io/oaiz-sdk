export const DtoFormDraftWarningCode = {
  MissingTranslation: "missing_translation",
} as const;
export type DtoFormDraftWarningCode = (typeof DtoFormDraftWarningCode)[keyof typeof DtoFormDraftWarningCode];
