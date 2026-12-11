import type { ReactNode } from 'react';
import type { ArrowStyle } from '../model/elements';
import type { ToolbarButtonId } from '../model/toolbar';

/**
 * The pictograms of the toolbar and of the settings bars: drawn on a grid of 20 with the
 * current color and shown 22 pixels large. All of them are original drawings.
 */

function Outline({ children }: { children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      className="block"
      width="22"
      height="22"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

const BUTTON_ICONS: Record<ToolbarButtonId, ReactNode> = {
  rect: <rect x="2.25" y="2.25" width="15.5" height="15.5" rx="3" />,
  ellipse: <circle cx="10" cy="10" r="8.25" />,
  arrow: <path d="M3 17L16.75 3.25M8.25 3.25h8.5v8.5" />,
  pen: (
    <>
      <path d="M12.75 2.75l3 3L7.5 14l-3.75.75L4.5 11l8.25-8.25z" />
      <path d="M3 17.75h14" />
    </>
  ),
  mosaic: (
    <>
      <rect x="2.25" y="2.25" width="15.5" height="15.5" rx="2.5" />
      <path d="M5.5 5.5H10V10H5.5zM10 10h4.5v4.5H10z" fill="currentColor" stroke="none" />
    </>
  ),
  text: <path d="M3.5 5.25v-2h13v2M10 3.25v13.5M7.25 16.75h5.5" />,
  highlight: (
    <>
      <rect x="2.25" y="2.25" width="15.5" height="15.5" rx="3" />
      <rect x="7" y="7" width="6" height="6" rx="1" />
    </>
  ),
  watermark: <path d="M3 9.5L9.5 3M3 17L17 3M10.5 17l6.5-6.5" />,
  pin: <path d="M6.75 2.75h6.5l-1 4.75 3 3.75H4.75l3-3.75-1-4.75zM10 11.25v6.25" />,
  // A page with arrows up and down: what is captured goes on beyond the visible part.
  scroll: (
    <>
      <rect x="3.25" y="2.25" width="13.5" height="15.5" rx="2.5" />
      <path d="M10 6v8M7.5 8.25L10 5.75l2.5 2.5M7.5 11.75l2.5 2.5 2.5-2.5" />
    </>
  ),
  undo: <path d="M7 4L3 8l4 4M3 8h8.5a4.5 4.5 0 010 9H8.5" />,
  save: (
    <>
      <path d="M10 2.75v10M5.75 8.75L10 13l4.25-4.25" />
      <path d="M2.75 13.25v2.5a1.5 1.5 0 001.5 1.5h11.5a1.5 1.5 0 001.5-1.5v-2.5" />
    </>
  ),
  exit: <path d="M3.25 3.25l13.5 13.5M16.75 3.25l-13.5 13.5" />,
  copy: <path d="M2.25 10.75l5 5 10.5-11.5" />,
};

export function ToolbarIcon({ id }: { id: ToolbarButtonId }) {
  return <Outline>{BUTTON_ICONS[id]}</Outline>;
}

const ARROW_STYLE_ICONS: Record<ArrowStyle, ReactNode> = {
  line: <path d="M4 16L16 4" />,
  wave: <path d="M4 16c1.5-3 3.5.5 5-2.5s-2-3.5 0-5 3.5.5 5-2.5 1-1.5 2-2" />,
  arrow: (
    <>
      <path d="M4 16l8.5-8.5" />
      <path d="M16 4l-2 7-1.7-3.3L9 6z" fill="currentColor" strokeWidth="1" />
    </>
  ),
  bold: <path d="M16 4l-2.2 8-2-2.6L4.3 16l-.3-.3 6.6-7.5L8 6.2z" fill="currentColor" strokeWidth="1" />,
};

export function ArrowStyleIcon({ style }: { style: ArrowStyle }) {
  return <Outline>{ARROW_STYLE_ICONS[style]}</Outline>;
}

/** A letter in a frame: text written on a filled box. */
export function TextFillIcon() {
  return (
    <Outline>
      <rect x="2.75" y="2.75" width="14.5" height="14.5" rx="2" />
      <path d="M6.5 7.5V6.25h7V7.5M10 6.25v7.5M8.5 13.75h3" />
    </Outline>
  );
}

/** A line drawn back and forth: pixelating by smearing. */
export function SmearIcon() {
  return (
    <Outline>
      <path d="M3 6.5c3.5-3 5.5 3 9 0s4 1 5 1.5M3 11.5c3.5-3 5.5 3 9 0s4 1 5 1.5M5 16.25h10" />
    </Outline>
  );
}

/** A box with marked corners: pixelating a dragged box. */
export function BoxSelectIcon() {
  return (
    <Outline>
      <rect x="4" y="4" width="12" height="12" />
      <path
        d="M2.5 2.5h3v3h-3zM14.5 2.5h3v3h-3zM2.5 14.5h3v3h-3zM14.5 14.5h3v3h-3z"
        fill="currentColor"
        stroke="none"
      />
    </Outline>
  );
}

/**
 * A cross on a disc: empties a text field. The disc is as large as the picture and sits half
 * a pixel below its middle, which is where it was measured.
 */
export function ClearIcon() {
  return (
    <svg
      aria-hidden="true"
      className="block"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      style={{ overflow: 'visible' }}
    >
      <circle cx="8" cy="8.5" r="8" fill="currentColor" />
      <path d="M5.25 5.75l5.5 5.5M10.75 5.75l-5.5 5.5" stroke="#FFFFFF" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

/** The mark on the chosen color and on the chosen entry of a list. */
export function CheckIcon({ size = 12 }: { size?: number }) {
  return (
    <svg
      aria-hidden="true"
      className="block"
      width={size}
      height={size}
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M2.25 6.5l2.5 2.5 5-5.5" />
    </svg>
  );
}

/** The arrow that marks a field as a list to choose from. */
export function CaretIcon() {
  return (
    <svg aria-hidden="true" className="block" width="8" height="8" viewBox="0 0 8 8">
      <path d="M0.75 2.25h6.5L4 6.25z" fill="currentColor" />
    </svg>
  );
}
