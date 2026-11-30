// The chat page's frame (components/Chat.astro): the sidebar drawer on phones and the menus at the bottom left.
// Nothing is stored and nothing is sent.

import { CLOSE_SIDE_EVENT } from '../lib/site';

export function mountAppShell(app: HTMLElement): void {
  const openBtn = app.querySelector<HTMLButtonElement>('[data-app-open]');
  const side = app.querySelector<HTMLElement>('.app__side');
  // The login dialog comes with the account (in the sidebar). The sidebar is hidden on phones while closed, and a
  // modal dialog inherits that, so it lives at the end of the body instead (account.ts keeps its own reference)
  const dialog = app.querySelector('dialog');
  if (dialog) document.body.append(dialog);

  const main = app.querySelector<HTMLElement>('.app__main');
  const top = app.querySelector<HTMLElement>('.app__top');
  const setOpen = (open: boolean) => {
    app.classList.toggle('is-side-open', open);
    openBtn?.setAttribute('aria-expanded', String(open));
    // An open drawer is modal: what is behind it cannot be reached by Tab or a screen reader
    if (side) {
      if (open) {
        side.setAttribute('role', 'dialog');
        side.setAttribute('aria-modal', 'true');
      } else {
        side.removeAttribute('role');
        side.removeAttribute('aria-modal');
      }
    }
    for (const el of [main, top]) if (el) el.inert = open;
    if (open) side?.querySelector<HTMLElement>('button, a')?.focus();
    else if (side?.contains(document.activeElement)) openBtn?.focus();
  };

  openBtn?.addEventListener('click', () => setOpen(true));
  // Widening past the phone layout closes the drawer (the sidebar is then always shown)
  window.matchMedia('(min-width: 761px)').addEventListener('change', (e) => {
    if (e.matches && app.classList.contains('is-side-open')) setOpen(false);
  });
  for (const el of app.querySelectorAll('[data-app-close]')) el.addEventListener('click', () => setOpen(false));
  document.addEventListener(CLOSE_SIDE_EVENT, () => {
    if (app.classList.contains('is-side-open')) setOpen(false);
  });

  // Menus at the bottom left (<details>): one at a time, closed by a click outside or Escape
  const menus = () => [...app.querySelectorAll<HTMLDetailsElement>('.app__foot details')];
  app.addEventListener(
    'toggle',
    (e) => {
      const d = e.target;
      if (!(d instanceof HTMLDetailsElement) || !d.open || !d.closest('.app__foot')) return;
      for (const m of menus()) if (m !== d && m.open && !m.contains(d) && !d.contains(m)) m.open = false;
    },
    true,
  );
  document.addEventListener('click', (e) => {
    const target = e.target as Node | null;
    // A click inside the login dialog (opened from the account menu) leaves the menus alone
    if (target instanceof Element && target.closest('dialog')) return;
    for (const m of menus()) if (m.open && target && !m.contains(target)) m.open = false;
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    // Escape inside the login dialog closes only the dialog
    if (document.querySelector('dialog[open]')) return;
    const open = menus().filter((m) => m.open && !m.parentElement?.closest('details'));
    if (open.length > 0) {
      for (const m of open) {
        m.open = false;
        m.querySelector('summary')?.focus();
      }
      return;
    }
    if (app.classList.contains('is-side-open')) setOpen(false);
  });
}
