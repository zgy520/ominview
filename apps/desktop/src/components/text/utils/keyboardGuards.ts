/** True when the key event belongs to a text field (or was already handled). */
export function isEditableKeyboardTarget(e: KeyboardEvent): boolean {
  if (e.defaultPrevented) return true;
  const targetEl =
    (e.target as HTMLElement | null) ?? (document.activeElement as HTMLElement | null);
  const tag = targetEl?.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    Boolean(targetEl?.isContentEditable)
  );
}

/** True while a modal dialog owns the keyboard. */
export function isModalDialogOpen(): boolean {
  return (
    typeof document !== 'undefined' &&
    Boolean(document.querySelector('[role="dialog"][aria-modal="true"]'))
  );
}
