import type { ImageDocumentInfo, ImageSiblingItem } from '../types/image';
import { invokeDocumentAction, invokeProviderAction } from './contractClient';
import { isTauriRuntime } from './transport';

export const imageClient = {
  async imageGetInfo(docId: number): Promise<ImageDocumentInfo> {
    return invokeDocumentAction(docId, 'image.get_info', null);
  },

  async imageListSiblings(docId: number): Promise<ImageSiblingItem[]> {
    return invokeDocumentAction(docId, 'image.list_siblings', null);
  },

  async imagePrefetch(uris: string[]): Promise<void> {
    if (!isTauriRuntime() || uris.length === 0) return;
    await invokeProviderAction('image', 'image.prefetch', { uris });
  },
};
