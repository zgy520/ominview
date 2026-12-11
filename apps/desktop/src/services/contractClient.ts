import type { TextActionMap } from '../generated/text';
import { docClient } from './docClient';

/** Actions migrated to the Rust-owned contract. The action selects both payload and result. */
export function invokeDocumentAction<K extends keyof TextActionMap>(
  docId: number,
  action: K,
  payload: TextActionMap[K]['request'],
  requestId = 0,
): Promise<TextActionMap[K]['response']> {
  return docClient.docInvoke<TextActionMap[K]['response']>(docId, action, payload, requestId);
}
