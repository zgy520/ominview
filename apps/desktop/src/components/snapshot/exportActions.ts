import { engineClient } from '../../services/engineClient';
import {
  compositeAnnotatedSnapshot,
  type SnapshotAnnotation,
  type SnapshotCapture,
  type SnapshotRect,
} from './snapshotCanvas';

/** `cancelled`: the user backed out of the save dialog; nothing went wrong. */
export type ExportOutcome = 'done' | 'cancelled' | 'failed';

/** Puts the region `crop` of the frozen frame, with its annotations, on the clipboard. */
export async function copySnapshot(
  capture: SnapshotCapture,
  crop: SnapshotRect,
  annotations: SnapshotAnnotation[],
): Promise<ExportOutcome> {
  try {
    const composited = compositeAnnotatedSnapshot(capture, crop, annotations);
    let copied = false;
    try {
      copied = await engineClient.copySnapshotToClipboard(
        composited.width,
        composited.height,
        composited.rgba,
      );
    } catch {
      copied = false;
    }
    if (!copied && typeof navigator !== 'undefined' && navigator.clipboard?.write) {
      // No desktop shell: fall back to the browser's clipboard.
      const pngBytes = await composited.toPngBytes();
      if (pngBytes && typeof ClipboardItem !== 'undefined') {
        const blob = new Blob([pngBytes.buffer as ArrayBuffer], { type: 'image/png' });
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        copied = true;
      }
    }
    return copied ? 'done' : 'failed';
  } catch {
    return 'failed';
  }
}

/** Saves the region `crop` of the frozen frame, with its annotations, as a PNG file. */
export async function saveSnapshot(
  capture: SnapshotCapture,
  crop: SnapshotRect,
  annotations: SnapshotAnnotation[],
): Promise<ExportOutcome> {
  try {
    const composited = compositeAnnotatedSnapshot(capture, crop, annotations);
    const pngBytes = await composited.toPngBytes();
    if (!pngBytes) return 'failed';
    const savedNative = await engineClient.saveSnapshotPng(pngBytes);
    if (savedNative === true) return 'done';
    if (savedNative === false) return 'cancelled';
    // No desktop shell: let the browser download the file.
    const blob = new Blob([pngBytes.buffer as ArrayBuffer], { type: 'image/png' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'omniview-snapshot.png';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return 'done';
  } catch {
    return 'failed';
  }
}
