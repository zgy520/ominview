import '@testing-library/jest-dom';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';
import projectCss from './index.css?raw';
import { assertNoLayoutViolations, registerProjectStyles } from './__tests__/support/layoutInvariants';

// The guard only understands Tailwind utilities and inline styles; teach it the layout semantics
// of the hand-written `.ov-*` classes (flex bars, nowrap buttons, capped tabs) from the real
// stylesheet so they can never drift apart.
registerProjectStyles(projectCss);

// Global layout guard: every test's final DOM is audited for structures that overflow their
// container in a real browser (see layoutInvariants.ts). RTL auto-cleanup is disabled in
// vite.config.ts (`RTL_SKIP_AUTO_CLEANUP`) so the DOM is still mounted when this hook runs.
afterEach(() => {
  try {
    assertNoLayoutViolations(document.body);
  } finally {
    cleanup();
  }
});
