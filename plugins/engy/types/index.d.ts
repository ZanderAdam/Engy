export type EngySession = {
  hookUrl: string | null;
  hookToken: string | null;
  memoryCapture: boolean;
};

declare module 'claude-code' {
  interface PluginState {
    engy: { session: EngySession; turn: number; gateRuns: Readonly<Record<string, number>> };
  }
}
