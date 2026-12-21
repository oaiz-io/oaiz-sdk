export interface DtoRustCodeDraft {
  codeFiles: Record<string, string> | null;
  testFiles: Record<string, string> | null;
}
