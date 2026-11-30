export const DtoChatType = {
  App: "app",
  Default: "default",
  Onboarding: "onboarding",
} as const;
export type DtoChatType = (typeof DtoChatType)[keyof typeof DtoChatType];
