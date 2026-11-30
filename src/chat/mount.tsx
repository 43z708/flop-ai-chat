// Render the chat screen. Called from a normal module script, without Astro islands (which need an inline script).
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ChatApp } from './ChatApp';

export function mountChat(el: HTMLElement): void {
  const strings = JSON.parse(el.dataset.strings ?? '{}') as Record<string, string>;
  el.replaceChildren();
  createRoot(el).render(
    <StrictMode>
      <ChatApp strings={strings} locale={el.dataset.locale ?? 'en'} />
    </StrictMode>,
  );
}
