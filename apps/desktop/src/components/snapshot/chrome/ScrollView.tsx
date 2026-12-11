import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { engineClient } from '../../../services/engineClient';
import type { RectTuple, ScrollProgress, SnapshotFramePayload } from '../../../types/snapshot';
import { copySnapshot, saveSnapshot } from '../exportActions';
import type { SnapshotFrame } from '../model/frame';
import type { PxRect } from '../model/geometry';
import { boxesOverlap, placeToolbar } from '../model/placement';
import { browserMeasurer } from '../render/text';
import { BAR, TOOLBAR } from '../tokens';
import { BarSeparator, BarSurface } from './BarSurface';
import { StageWidget } from './StageWidget';
import { ToolbarIcon } from './ToolbarIcons';

type Hint = 'scroll_hint' | 'scroll_manual' | 'scroll_end' | 'scroll_full';
const HINT_MS = 2000;
const hintKeys: Record<Hint,string> = { scroll_hint:'snapshot.scroll_hint', scroll_manual:'snapshot.scroll_manual', scroll_end:'snapshot.scroll_end', scroll_full:'snapshot.scroll_full' };

/** The long image stays in the shell; the canvas receives only the latest fitting thumbnail. */
export function ScrollView({ frame, selection, setLocked, onClose, onSaved, onCopied }: {
  frame: SnapshotFrame; selection: PxRect; setLocked: (value: boolean) => void;
  onClose: () => void; onSaved: () => void; onCopied: () => void;
}) {
  const { t } = useTranslation();
  const [progress, setProgress] = useState<ScrollProgress | null>(null);
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState<Hint | null>(null);
  const [error, setError] = useState(false);
  const [preview, setPreview] = useState<SnapshotFramePayload | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const notice = useRef<HTMLDivElement>(null);
  const mounted = useRef(false);
  const acting = useRef(false);
  const latest = useRef<ScrollProgress | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hintEpoch = useRef(0);
  const pending = hint === 'scroll_hint' || hint === 'scroll_manual';
  const running = progress?.state === 'running';
  const label = t(running || pending ? 'snapshot.scroll_pause' : progress ? 'snapshot.scroll_resume' : 'snapshot.scroll_start');
  const extra = Math.max(0, ...['snapshot.scroll_start','snapshot.scroll_pause','snapshot.scroll_resume'].map(k => Math.ceil(browserMeasurer.width('14px sans-serif', t(k))) - 56));
  const { box, monitor } = placeToolbar(selection, frame.monitors, 268 + extra);
  const { scale, rect } = monitor;
  const gap = Math.round(8 * scale);
  const rightRoom = rect.right - selection.right - gap;
  const leftRoom = selection.left - rect.left - gap;
  const leftSide = rightRoom < Math.min(360 * scale, selection.right - selection.left) && leftRoom > rightRoom;
  const maxWidth = Math.floor(Math.max(0, Math.min(360 * scale, leftSide ? leftRoom : rightRoom)));
  const bottom = Math.min(selection.bottom, rect.bottom);
  const maxHeight = Math.max(0, bottom - rect.top);
  const toDesktop = (r: PxRect): RectTuple => [Math.floor(frame.origin.x + r.left), Math.floor(frame.origin.y + r.top), Math.ceil(frame.origin.x + r.right), Math.ceil(frame.origin.y + r.bottom)];
  const cancelHint = () => { hintEpoch.current++; clearTimeout(timer.current); setHint(null); };
  function accept(p: ScrollProgress) {
    if (!mounted.current || (latest.current && latest.current.revision >= p.revision)) return;
    latest.current = p;
    setProgress(p);
    if (p.state === 'at_end' || p.state === 'full') setHint(p.state === 'full' ? 'scroll_full' : 'scroll_end');
  }
  useEffect(() => {
    mounted.current = true;
    let disposed = false;
    const sub = engineClient.onScrollProgress(p => { if (!disposed && latest.current) accept(p); });
    void sub.catch(() => { if (!disposed) setError(true); });
    return () => { disposed = true; mounted.current = false; hintEpoch.current++; clearTimeout(timer.current); void sub.then(off => off()).catch(() => {}); };
  }, []);

  useEffect(() => {
    if (!progress?.height || !maxWidth || !maxHeight) return;
    let current = true;
    void engineClient.scrollPreview(maxWidth, maxHeight).then(image => { if (current) setPreview(image); }).catch(() => {});
    return () => { current = false; };
  }, [progress?.height, maxWidth, maxHeight]);
  useLayoutEffect(() => {
    if (!preview) return;
    canvas.current?.getContext('2d')?.putImageData(new ImageData(preview.rgba as Uint8ClampedArray<ArrayBuffer>, preview.width, preview.height), 0, 0);
  }, [preview]);

  useLayoutEffect(() => {
    if (!hint || !notice.current) return;
    const el = notice.current;
    const width = Math.ceil(el.offsetWidth * scale), height = Math.ceil(el.offsetHeight * scale);
    const x = Math.floor((selection.left + selection.right - width) / 2) + frame.origin.x;
    const y = Math.floor((selection.top + selection.bottom - height) / 2) + frame.origin.y;
    const epoch = ++hintEpoch.current;
    void engineClient.scrollNotice([x, y, x + width, y + height]).then(() => {
      if (epoch !== hintEpoch.current) return;
      timer.current = setTimeout(() => {
        if (epoch !== hintEpoch.current) return;
        setHint(null);
        const cmd = pending ? engineClient.runScroll(true).then(accept) : engineClient.scrollNotice(null);
        void cmd.catch(() => { if (mounted.current) setError(true); });
      }, HINT_MS);
    }).catch(() => { if (epoch === hintEpoch.current) { setHint(null); setError(true); } });
    return () => { hintEpoch.current++; clearTimeout(timer.current); };
  }, [hint, pending, selection, frame.origin, scale]);

  async function perform(action: 'toggle' | 'exit' | 'save' | 'copy') {
    if (acting.current) return;
    acting.current = true; setBusy(true); setError(false);
    cancelHint();
    try {
      if (action === 'exit') { onClose(); return; }
      if (action === 'toggle') {
        if (progress) {
          if (pending) { await engineClient.scrollNotice(null); return; }
          accept(await engineClient.runScroll(!running));
        } else {
          setLocked(true);
          const controlRect = { left: box.left, top: box.top, right: box.left + box.width, bottom: box.top + box.height };
          const covered = boxesOverlap(box, { left: selection.left, top: selection.top, width: selection.right - selection.left, height: selection.bottom - selection.top });
          const p = await engineClient.startScroll(toDesktop(selection), covered ? toDesktop(controlRect) : null);
          if (mounted.current) { accept(p); setHint(p.manual ? 'scroll_manual' : 'scroll_hint'); }
        }
      } else {
        let done: boolean;
        if (!progress || (!running && !progress.height)) {
          if (progress) { await engineClient.finishScroll('cancel'); latest.current = null; setProgress(null); setLocked(false); }
          const outcome = await (action === 'save' ? saveSnapshot : copySnapshot)(frame, selection, []);
          if (outcome === 'failed') throw new Error();
          done = outcome === 'done';
        } else {
          accept(await engineClient.runScroll(false));
          done = await engineClient.finishScroll(action);
        }
        if (done && mounted.current) { (action === 'save' ? onSaved : onCopied)(); onClose(); }
        else if (!done && latest.current && mounted.current) await engineClient.scrollNotice(null);
      }
    } catch { if (mounted.current) { setError(true); if (!latest.current) setLocked(false); } }
    finally { acting.current = false; if (mounted.current) setBusy(false); }
  }

  return <>
    {hint && <StageWidget left={(selection.left + selection.right) / 2} top={(selection.top + selection.bottom) / 2} scale={scale} className="pointer-events-none z-30">
      <div role="status" ref={notice} className="w-max wrap-anywhere px-2 py-1 text-center text-lg font-bold text-white"
        style={{ transform: 'translate(-50%, -50%)', background: '#171a1d', minHeight: 36, maxWidth: (rect.right - rect.left) / scale }}>{t(hintKeys[hint])}</div>
    </StageWidget>}
    {preview && maxWidth > 0 && <canvas ref={canvas} data-testid="scroll-preview" className="pointer-events-none absolute"
      width={preview.width} height={preview.height} style={{ left: leftSide ? selection.left-gap-preview.width : selection.right+gap, top: bottom-preview.height }} />}
    <StageWidget left={box.left} top={box.top} scale={scale} testId="scroll-toolbar" className="z-30" style={{cursor:'default'}}>
      <BarSurface width={268 + extra} role="toolbar" label={t('snapshot.action_scroll')}>
        <span aria-hidden="true" className="absolute" style={{left:10,top:8}}>⠿</span>
        <button type="button" disabled={busy || progress?.state === 'full'} onClick={() => void perform('toggle')}
          className="absolute truncate rounded hover:bg-[#E0E2E4]" style={{insetInlineStart:32,top:6,width:90+extra,height:28,fontSize:14}}>
          <span aria-hidden="true">{running || pending ? 'Ⅱ' : '▶'} </span>{label}</button>
        <BarSeparator center={135 + extra} height={20}/>
        {(['save','exit','copy'] as const).map((id,i) => <button type="button" key={id} disabled={busy}
          aria-label={t(id === 'copy' ? 'snapshot.scroll_finish' : id === 'exit' ? 'snapshot.action_exit' : 'snapshot.action_save')}
          onClick={() => void perform(id)} className="absolute grid place-items-center rounded hover:bg-[#E0E2E4]"
          style={{ insetInlineStart:147 + extra + i*40,top:6,width:28,height:28,color:id === 'exit'?TOOLBAR.exitColor:id === 'copy'?TOOLBAR.copyColor:BAR.ink }}><ToolbarIcon id={id}/></button>)}
        {error && <div role="alert" className="absolute top-full rounded bg-black px-2 text-white">{t('snapshot.capture_failed')}</div>}
      </BarSurface>
    </StageWidget>
  </>;
}
