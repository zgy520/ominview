import type { TextActionMap } from '../generated/text';
import type { TextInsightsActionMap } from '../generated/insights';
import { docClient } from './docClient';

type DocumentActionMap = TextActionMap & TextInsightsActionMap;

/** Actions migrated to the Rust-owned contract. The action selects both payload and result. */
export function invokeDocumentAction<K extends keyof DocumentActionMap>(
  docId: number,
  action: K,
  payload: DocumentActionMap[K]['request'],
  requestId = 0,
): Promise<DocumentActionMap[K]['response']> {
  return docClient.docInvoke<DocumentActionMap[K]['response']>(docId, action, payload, requestId);
}
