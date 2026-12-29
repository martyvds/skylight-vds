import { useEffect, useRef, type RefObject } from 'react';

type Listenable = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;

/**
 * Close a popover on a pointer press outside it or on Escape. `isInside`
 * gets the event target. Returns a dispose function.
 */
export function attachDismiss({
  doc = document,
  isInside,
  onClose,
}: {
  doc?: Listenable;
  isInside: (target: EventTarget | null) => boolean;
  onClose: () => void;
}): () => void {
  const onDown = (e: Event) => {
    if (!isInside(e.target)) onClose();
  };
  const onKey = (e: Event) => {
    if ((e as KeyboardEvent).key === 'Escape') onClose();
  };
  // Capture phase, so taps on elements that stop propagation still close it.
  const capture = { capture: true };
  doc.addEventListener('pointerdown', onDown, capture);
  doc.addEventListener('keydown', onKey, capture);
  return () => {
    doc.removeEventListener('pointerdown', onDown, capture);
    doc.removeEventListener('keydown', onKey, capture);
  };
}

/** While `open`, close on outside presses (outside `ref`) and on Escape. */
export function useDismiss(open: boolean, ref: RefObject<HTMLElement | null>, onClose: () => void): void {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    return attachDismiss({
      isInside: (t) => !!ref.current && t instanceof Node && ref.current.contains(t),
      onClose: () => close.current(),
    });
  }, [open, ref]);
}
