// The one loading mark for every wait (a request, a connection, an answer): the chip's square turning a quarter at a
// time. The same mark is drawn by `.spin` in plain HTML (the account menu), so every wait looks the same.

/** The mark alone, hidden from assistive technology (the text beside it says what is awaited). */
export function Spinner({ tone }: { tone?: 'accent' | 'ink' }) {
  return <span className="spin" data-tone={tone} aria-hidden="true" />;
}

/** The mark with what is awaited, announced politely. `block` centres it in an empty area (a screen still loading). */
export function Loading({ label, block = false }: { label?: string; block?: boolean }) {
  return (
    <span className={block ? 'loading loading--block' : 'loading'} role="status" aria-busy="true">
      <Spinner />
      {label ? <span>{label}</span> : null}
    </span>
  );
}
