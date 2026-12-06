import type { ImageDocumentInfo, ImageSiblingItem } from '../types/image';
import { docClient } from './docClient';
import { isTauriRuntime } from './transport';

export const imageClient = {
  async imageGetInfo(docId: number): Promise<ImageDocumentInfo> {
    return docClient.docInvoke<ImageDocumentInfo>(docId, 'image.get_info');
  },

  async imageListSiblings(docId: number): Promise<ImageSiblingItem[]> {
    return docClient.docInvoke<ImageSiblingItem[]>(docId, 'image.list_siblings');
  },

  async imagePrefetch(uris: string[]): Promise<void> {
    if (!isTauriRuntime() || uris.length === 0) return;
    await docClient.providerInvoke('image', 'image.prefetch', { uris });
  },
};
