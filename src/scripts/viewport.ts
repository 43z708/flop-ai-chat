// When the software keyboard shrinks the visible area, keep the bottom-attached input and dialog from being hidden under the keyboard.
// By default, the keyboard shrinks only the "visual viewport" and not the layout viewport (iOS Safari, Android Chrome 108+).
// So elements attached to the bottom of the screen (position: sticky / fixed) end up under the keyboard unless something is done.
// 1. With interactive-widget=resizes-content in the viewport meta (Base.astro), supporting browsers (Chrome 108+) shrink the whole layout. The difference below is then 0 and this module does nothing.
// 2. In unsupporting browsers (iOS Safari etc.), expose the visualViewport difference as CSS variables.
//    --kb: height hidden from the bottom by the keyboard (etc.). --vvh: visible height. --vvt: top edge of the visible area. html[data-kb] is set.
// Nothing is stored and nothing is sent. The content of inputs is never read.

/** Differences at or below this are treated as address-bar resizing, not the keyboard (the iPad input assistant bar is around 60px) */
export const KEYBOARD_MIN = 100;

export interface ViewportMetrics {
  /** Height of the layout viewport (documentElement.clientHeight) */
  layoutHeight: number;
  height: number;
  offsetTop: number;
  scale: number;
}

/** Height (px) hidden from the bottom by the keyboard. 0 during pinch zoom and for small differences */
export function keyboardInset(m: ViewportMetrics): number {
  if (m.scale > 1.01) return 0;
  const inset = Math.round(m.layoutHeight - m.height - m.offsetTop);
  return inset >= KEYBOARD_MIN ? inset : 0;
}

/** Reflect visualViewport changes in the CSS variables on html. Returns a function that detaches. Does nothing in unsupporting browsers */
export function watchViewport(
  root: HTMLElement = document.documentElement,
  vv: VisualViewport | null = window.visualViewport,
): () => void {
  if (!vv) return () => undefined;
  let frame = 0;
  const apply = () => {
    frame = 0;
    const kb = keyboardInset({
      layoutHeight: root.clientHeight,
      height: vv.height,
      offsetTop: vv.offsetTop,
      scale: vv.scale,
    });
    if (kb > 0) {
      root.style.setProperty('--kb', `${kb}px`);
      root.style.setProperty('--vvh', `${Math.round(vv.height)}px`);
      root.style.setProperty('--vvt', `${Math.round(vv.offsetTop)}px`);
      root.dataset.kb = '';
    } else {
      for (const p of ['--kb', '--vvh', '--vvt']) root.style.removeProperty(p);
      delete root.dataset.kb;
    }
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(apply);
  };
  vv.addEventListener('resize', schedule);
  vv.addEventListener('scroll', schedule);
  apply();
  return () => {
    vv.removeEventListener('resize', schedule);
    vv.removeEventListener('scroll', schedule);
    if (frame) cancelAnimationFrame(frame);
  };
}
