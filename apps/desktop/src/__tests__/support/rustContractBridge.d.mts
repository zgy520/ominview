export interface RustContractBridge {
  fixtures: Record<string, string>;
  request(command: string, args: unknown): Promise<unknown>;
  close(): Promise<void>;
}

export function startRustContractBridge(target?: 'core' | 'desktop'): Promise<RustContractBridge>;
