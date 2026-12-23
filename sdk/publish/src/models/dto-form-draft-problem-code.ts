export const DtoFormDraftProblemCode = {
  Cycle: "cycle",
  DefinitionInvalid: "definition_invalid",
  DuplicateKey: "duplicate_key",
  LaterPageReference: "later_page_reference",
  MissingRuleMessage: "missing_rule_message",
  PartUnavailable: "part_unavailable",
  RegexRefused: "regex_refused",
  RepeatScope: "repeat_scope",
  SelfReference: "self_reference",
  TypeMismatch: "type_mismatch",
  UnknownField: "unknown_field",
  WorkLimitExceeded: "work_limit_exceeded",
} as const;
export type DtoFormDraftProblemCode = (typeof DtoFormDraftProblemCode)[keyof typeof DtoFormDraftProblemCode];
