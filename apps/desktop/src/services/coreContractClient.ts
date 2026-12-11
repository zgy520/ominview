import { invoke } from '@tauri-apps/api/core';
import type { CoreCommandMap } from '../generated/core';

/** Low-level typed transport; no dependency on docClient or viewer action clients. */
export function invokeCoreCommand<K extends keyof CoreCommandMap>(
  command: K,
  args: CoreCommandMap[K]['request'],
): Promise<CoreCommandMap[K]['response']> {
  return invoke<CoreCommandMap[K]['response']>(command, args);
}
