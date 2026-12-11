import type { PdfActionMap } from '../generated/pdf';
import type { TextActionMap } from '../generated/text';
import { invoke } from '@tauri-apps/api/core';
import type { DesktopPdfCommandMap } from '../generated/desktop/pdf';
import type { DesktopTextCommandMap } from '../generated/desktop/text';
import type { TextInsightsActionMap } from '../generated/insights';
import { docClient } from './docClient';

type DesktopCommandMap = DesktopTextCommandMap & DesktopPdfCommandMap;
type DocumentActionMap = TextActionMap & TextInsightsActionMap & PdfActionMap;

/** Native shell commands have their own Rust-owned contract and keep flat IPC arguments. */
export function invokeDesktopCommand<K extends keyof DesktopCommandMap>(
  command: K,
  args: DesktopCommandMap[K]['request'],
): Promise<DesktopCommandMap[K]['response']> {
  return invoke<DesktopCommandMap[K]['response']>(command, args);
}

/** Actions migrated to the Rust-owned contract. The action selects both payload and result. */
export function invokeDocumentAction<K extends keyof DocumentActionMap>(
  docId: number,
  action: K,
  payload: DocumentActionMap[K]['request'],
  requestId = 0,
): Promise<DocumentActionMap[K]['response']> {
  return docClient.docInvoke<DocumentActionMap[K]['response']>(docId, action, payload, requestId);
}
