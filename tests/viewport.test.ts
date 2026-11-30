// The calculation when the keyboard shrinks the visible area, and how visualViewport changes are applied (src/scripts/viewport.ts)
import { afterEach, describe, expect, it, vi } from 'vitest';
import { keyboardInset, KEYBOARD_MIN, watchViewport } from '../src/scripts/viewport';

const m = (over: Partial<Parameters<typeof keyboardInset>[0]> = {}) => ({
  layoutHeight: 844,
  height: 844,
  offsetTop: 0,
  scale: 1,
  ...over,
});

describe('keyboardInset', () => {
  it('0 when not shrunk', () => expect(keyboardInset(m())).toBe(0));
  it('the keyboard height when shrunk by the keyboard', () => expect(keyboardInset(m({ height: 484 }))).toBe(360));
  it('on iOS the visual viewport shifts up with the keyboard; subtract the shift', () =>
    expect(keyboardInset(m({ height: 484, offsetTop: 120 }))).toBe(240));
  it('0 for small differences (address bar resizing, input accessory bar)', () =>
    expect(keyboardInset(m({ height: 844 - (KEYBOARD_MIN - 1) }))).toBe(0));
  it('0 while pinch-zooming (it looks shrunk because of the zoom)', () =>
    expect(keyboardInset(m({ height: 400, scale: 2 }))).toBe(0));
  it('0 difference in browsers that shrink the whole layout', () =>
    expect(keyboardInset(m({ layoutHeight: 484, height: 484 }))).toBe(0));
});

describe('watchViewport', () => {
  afterEach(() => vi.unstubAllGlobals());

  function setup() {
    const queue: Array<() => void> = [];
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => queue.push(f));
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const props = new Map<string, string>();
    const root = {
      clientHeight: 844,
      dataset: {} as Record<string, string>,
      style: { setProperty: (k: string, v: string) => props.set(k, v), removeProperty: (k: string) => props.delete(k) },
    } as unknown as HTMLElement;
    const vv = Object.assign(new EventTarget(), { height: 844, offsetTop: 0, scale: 1 }) as unknown as VisualViewport &
      EventTarget;
    const flush = () => queue.splice(0).forEach((f) => f());
    return { root, vv, props, flush };
  }

  it('sets the variable and data-kb on resize and removes them when restored', () => {
    const { root, vv, props, flush } = setup();
    const stop = watchViewport(root, vv);
    expect(props.size).toBe(0);
    (vv as { height: number }).height = 484;
    vv.dispatchEvent(new Event('resize'));
    flush();
    expect(props.get('--kb')).toBe('360px');
    expect(props.get('--vvh')).toBe('484px');
    expect('kb' in root.dataset).toBe(true);
    (vv as { height: number }).height = 844;
    vv.dispatchEvent(new Event('resize'));
    flush();
    expect(props.size).toBe(0);
    expect('kb' in root.dataset).toBe(false);
    stop();
  });

  it('stops watching changes after it is released', () => {
    const { root, vv, props, flush } = setup();
    const stop = watchViewport(root, vv);
    stop();
    (vv as { height: number }).height = 484;
    vv.dispatchEvent(new Event('resize'));
    flush();
    expect(props.size).toBe(0);
  });

  it('does nothing in browsers without visualViewport', () => {
    expect(() => watchViewport({} as HTMLElement, null)()).not.toThrow();
  });
});
