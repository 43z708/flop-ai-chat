// The site's one dialog pattern (.dlg in global.css): a native <dialog> opened with showModal (top layer, inert
// background, Esc closes), whose content changes view in place ([data-step]) instead of stacking a second dialog.
// Stacking breaks Esc, focus return and the phone sheet, and app-shell.ts moves only one dialog out of the sidebar.

export interface DialogController {
  /** Opens (or keeps open) the dialog and shows one view. Focus moves to the view's title. */
  show(view: string, title: string, o?: { back?: boolean }): void;
  close(): void;
  readonly el: HTMLDialogElement;
}

export function controlDialog(
  el: HTMLDialogElement,
  o: { onClose?: () => void; onBack?: () => void; confirmClose?: () => boolean } = {},
): DialogController {
  let opener: Element | null = null;
  const title = el.querySelector<HTMLElement>('h2');
  const back = el.querySelector<HTMLElement>('.dlg__back');

  const close = () => {
    if (o.confirmClose && !o.confirmClose()) return;
    el.close();
  };
  // Esc: the same question as the close button (e.g. a new key not saved yet)
  el.addEventListener('cancel', (e) => {
    if (o.confirmClose && !o.confirmClose()) e.preventDefault();
  });
  el.addEventListener('click', (e) => {
    // A press on the backdrop (outside the dialog box) closes it
    if (e.target === el) close();
  });
  el.querySelector('.dlg__x')?.addEventListener('click', close);
  back?.addEventListener('click', () => o.onBack?.());
  el.addEventListener('close', () => {
    o.onClose?.();
    // Back to what opened it; when that is gone (a closed drawer), to the account button
    const target =
      opener instanceof HTMLElement && opener.isConnected && opener.offsetParent !== null
        ? opener
        : document.querySelector<HTMLElement>('[data-el="acct-login"]:not([hidden]), .account__chip');
    target?.focus();
    opener = null;
  });

  return {
    el,
    show(view, text, opts = {}) {
      if (!el.open) {
        opener = document.activeElement;
        el.showModal();
      }
      for (const v of el.querySelectorAll<HTMLElement>('[data-step]')) v.hidden = v.dataset.step !== view;
      if (title) title.textContent = text;
      if (back) back.hidden = !opts.back;
    },
    close,
  };
}
