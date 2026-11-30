# Design policy

The concept is a **test bench**. The honest core of this site is "this is a test network, not real money, and the ones answering are machines run by strangers." We do not hide that; we make it the visual lead.

Do not move toward the logo, colors or typefaces of FLOP's official project (FLOP Labs), or toward the look of any other third-party site. It must not look official (pair this with the "independent tool" wording).

## Decision (2026-11-22): the look

- A 20-persona simulated panel preferred the burnt-orange look (13 of 20; trust 3.8 against 3.15 and 2.1) and asked for it to be less saturated.
- Third-party tools in other crypto ecosystems keep their own name, mark and accent and share only the dark ground and monospace numerals; this site does the same. It replaces the earlier green, cool-gray look (2026-11-21).

## Distance from the official look (re-confirmed 2026-11-22; the official base was read 2026-11-21 with GET)

- The official base: a deep navy ground (`#0A1128`, hue 227°), cyan (`#00B4D8`, hue 190°), electric green (`#32D74B`, hue 129°), a monospace typeface (Space Mono), a pixel-grid logo, an octagon chip and a rabbit mascot. Dark is the main theme.
- This site should be **comfortable next to the official look, yet clearly a different thing when placed side by side**:
  - The ground is warm: a near-black brown in dark (`#14110f`, hue about 24°; the official is blue-navy at 227°) and warm paper in light (`#f4efea`). No navy, no cool gray.
  - The accent is one burnt orange (hue 14° in light, 13° in dark). It is about 176° from the official cyan and about 115° from the official electric green. Its saturation is held down on purpose (the panel asked for less).
  - The error colour is a crimson shifted toward magenta (hue about 328° in light, 332° in dark), so it stays clearly apart from the orange (about 45° away) and is always paired with a symbol and text.
  - No yellow. Yellow with black is the same colour scheme as a large crypto exchange and is common on fake sites impersonating that exchange (2026-11-21, the requester's decision). No glow, no gradients (the meter's tick pattern and the banner's marker stripes are the only repeating patterns), no drop shadows.
  - Links are marked by underline, not colour, and there is no blue-ish text colour. The typefaces are Inter and Noto Sans JP, plus the system monospace stack for labels and numbers (not Space Mono). The site's own mark is a chip with a speech-bubble tail (below). Do not use the official pixel-grid lettering, the octagon chip or the mascot.
- Also draw from the subject: FLOP is a unit of computation. Use the vocabulary of instruments, scales and test benches (a meter with ticks, aligned digits, a small unit attached, marker stripes). Do not lean toward gambling (cards) or toward the meaning of "failure".
- Corners are square-ish: `--r-s` 2px, `--r-m` 3px, `--r-l` 4px.

## Tagline (decided 2026-11-22)

- "Built for the FLOP ecosystem" (`chat.tagline`, English on both language versions) with the line under it (`chat.taglineLine`). It appears in the first view of the logged-out chat page (under the h1) and in the guide's "About this site" (after the "independent tool" paragraph). The line under it ends with "unofficial", so the unofficial wording is always in the adjacent block. The top strip carries it on wide screens only (`bench.unofficial`; English "Unofficial. Built for the FLOP ecosystem.", translated on the Japanese pages); on phones the strip shows the short line `bench.short`.
- On the logged-out chat it is the catchphrase: a display line in the accent colour (`--t-h2`, heavy) directly under the page heading, with the plain line that carries the unofficial wording right under it (decided 2026-11-22; the earlier inline bold text read too weak). Elsewhere it is plain text in the existing type scale and colours. It is never locked to the wordmark, the mark or the favicon (the "unofficial, by kiyocrypt" tag is in the footer brand line, not in the header). The OG image (`public/og.png`, source `scripts/og-source.html`, rendered by `scripts/render-og.mjs`) may carry the tagline only together with the unofficial line ("Unofficial, by kiyocrypt"), set at least as large as the tagline; this is the one place where the tagline sits near the mark. It is a statement of purpose, not a claim of affiliation (AGENTS.md, Critical rule 7).

## Color

- **The values are in `src/styles/global.css`, which is the source of truth.** This document does not write values. Token names and roles:

  | Token | Role |
  |---|---|
  | `--paper` | The page ground (the workbench). Warm paper in light; a warm near-black in dark |
  | `--surface` | Panel surfaces (chat body, dialogs, the account menu) |
  | `--sand` | Recessed surfaces (the history column, the user's own message, tool rows, the ground of notices) |
  | `--field` | The ground of input fields |
  | `--line` / `--line-strong` | Decorative dividers / borders of controls and meaningful rules (non-text 3:1 or more) |
  | `--ink` / `--muted` | Primary text (a deep warm ink) / supplementary text |
  | `--accent` / `--accent-hover` / `--on-accent` | Burnt orange. Surfaces for what can be operated, the current step and the credit meter's fill, and the text on them |
  | `--btn-bg` / `--btn-hover` / `--btn-text` / `--btn-border` | Primary button (orange surface; white text in light, near-black text in dark) |
  | `--band-bg` / `--band-stripe` | The ground of the under-test band (a warm neutral sunk slightly below the ground) and the stripes at both ends |
  | `--plate-bg` / `--plate-text` | The inverted plate ("devnet"). Text in the ground color on an ink surface |
  | `--focus-in` | The inner gap of the focus ring (the ground color) |
  | `--error` / `--ok` | Error (crimson toward magenta, apart from the orange) / success (the green used for the check mark). Both come with a symbol and text, and never rely on colour alone |
  | `--ink-deep` / `--on-deep` | Surface of code blocks / their text |
  | `--accent-soft` | Tinted ground of the selected choice card (2026-11-24) |
  | `--sand-strong` | A deeper recess: the step rail, plates on sand |
  | `--umber` / `--on-umber` | The second neutral: the disclosure edge (who runs a miner) |
  | `--panel` / `--on-panel` / `--panel-muted` / `--panel-line` | The readout bar above the chat, dark in both themes. Inside it `chat.css` maps every token to its dark value, so its parts keep their contrast |
  | `--ok-soft` / `--error-soft` | Grounds of a done step number and of failure notices |

- **Orange is the mark of "what can be operated and the current step"**, and is used only for the primary button, the plate of the current step (setup, the steps before login, the steps for creating a key), the focus ring, and the credit meter's fill. The band, notices and plates are neutral (ink and warm gray). Orange is not used as a body text colour. The site's mark in the header takes the accent as a graphic, not as text.
- Body text 4.5:1 or more, non-text 3:1 or more. Text on the orange surface is white (light, 4.95:1) or near-black (dark, 5.81:1). Measured 2026-11-22: ink on ground 15.6 (light) / 16.1 (dark); muted on the recessed surface 6.1 / 5.9; error on the ground 6.6 / 8.1 and on the recessed surface 5.9 / 6.9; ok on the ground 5.7 / 9.9; `--line-strong` on ground and recessed surface 4.5 and 4.0 (light) / 4.6 and 3.9 (dark).
- **Components (2026-11-24)**: one choice card (`.mode`, `.choice`: radio, title, one-line point, state; selected = orange edge on `--accent-soft`; unavailable = dashed with a one-line reason), one step (number plate, title, state; the current step's content sits on a framed panel with a 3px orange edge; a done step folds to its result; a future step has a dashed number), one plate (mono, 2px corners; filled for the network, outline for ids), one notice (3px left edge: ink for information, crimson on `--error-soft` for failure, umber for disclosure), and one readout bar (dark panel). The selected card is the one exception to "orange only for what can be operated and the current step": it marks the user's current choice.
- Three themes: light / dark / auto (button in the guide's header and in the chat's menu, `public/theme.js`).

## Typography

- Inter (variable) and Noto Sans JP (variable). Self-hosted (`@fontsource-variable/*`). No external fonts are loaded.
- Six text sizes (by role): meta (around 13px) / UI (15px) / body (17px) / three heading levels (h3, h2, h1). Japanese headings are one step smaller.
- Three weights: 400 (body) / 600 (emphasis, subheadings, buttons) / 800 (h1, wordmark, the large balance digits).
- Monospace (the `--mono` system stack; a webfont is a later decision) is used for plate labels (the network plate, the miner plate), numbers (balance, counts, times, token counts, step numbers), addresses, miner ids, secret keys and code, always with `font-variant-numeric: tabular-nums`. Headings, body and buttons stay in Inter / Noto Sans JP.
- Japanese has wider line spacing (1.85 for body, 1.9 for model answers), and headings wrap at phrase boundaries (`auto-phrase`). English h1 and h2 are slightly tightened (-0.01em, line height 1.2), h3 is untracked, and the mono labels (plates, addresses, keys) use 0. Spacing uses the 4px scale `--s-1` to `--s-10` in `global.css`. A line is under 80 characters in English and about 40 in Japanese (the body width is around 40rem).
- The wordmark is the text "FLOP AI Chat" (weight and letter spacing) plus the site's own mark before it: a chip with pins on top, left and right and a speech-bubble tail at bottom-right, with two text lines cut out of the body. The mark is inline SVG in the header (`aria-hidden`, colour from `--accent`; no `<img>`), and `public/favicon.svg` is the same shape with real cut-outs. The header carries only the mark and the name (its `aria-label`, `brand.label`, still says unofficial). The "unofficial, by kiyocrypt" tag (`brand.tag`) moved to a brand line at the top of the footer (decided 2026-11-22: beside the wordmark it felt too loud); the test band keeps the word unofficial visible at every width.
- Do not use all-caps labels, decorative labels above headings, metadata joined with middle dots, or trailing arrows on buttons and links.

## Structure and the four voices

Structure carries information. Numbers appear only where there is an order (the setup steps, the steps for creating a key, the guide's "Getting started"). Borders and dividers are used to tell apart things that mean different things. The chat distinguishes four voices:

- The user's own message: a recessed gray surface, pushed to the right.
- A third-party miner's answer: a vertical line on the left and a plate on the first line, "Answer from a third-party miner" (with the miner that processed it, if known). Tool results, the body and the cost go inside this line. When it fails, the line turns crimson.
- Tool results: a small row with a thin border (a mark of ✓ / … / ! and text). When opened, only the links of the result headings.
- Site notices: a dark edge (ink) on the left.

## Layout

- There are two pages: chat (`/`) and guide (`/guide`). Explanations are gathered in the guide, and the chat holds only the short text needed to operate.
- The chat page is an app screen, like other AI chat apps (decided 2026-11-24): no test band, header or footer. A sidebar on the left (brand, "New chat", history; at the bottom left, the network plate and "No real funds. Unofficial." always on screen, the account, and a menu button opening the guide, the language, the theme and the footer's content). The conversation fills the rest; only it scrolls, and the input stays at the bottom. On phones a slim top bar (menu button and brand) opens the sidebar as a drawer. Logged out, the page keeps the same frame. The guide keeps the band, header and footer below.
- Toasts (`chat/toast.tsx`, own component): short notices at the top of the conversation column, on the same dark panel as the payment bar, with a left rule (ember while a step runs by itself, green when done, crimson when it failed) and at most one button (such as "Undo"). They carry what needs no choice: connecting to a miner, the faucet request, a finished settlement, a save or delete failure, a deleted chat. Anything the user must decide stays in the page.
- Loading: every wait shows the same mark (`chat/components/Loading.tsx`, `.spin`): the chip's square turning a quarter at a time (a slow fade under reduced motion), with text saying what is awaited.
- On the guide, at the very top, place exactly **one under-test band** (the only bold part of the site). An achromatic sunk surface, marker stripes at both ends (achromatic shades), an inverted "devnet" plate, and real data in the middle (the network name `net.name`, that it is for testing, that real funds are not used, and that it is unofficial). When we move to testnet, it still works with only `net.name` and the text changing. On phones the stripes are thinner and the explanation becomes a short single line, "No real funds. Unofficial." (the footer brand line carries "unofficial, by kiyocrypt"; the band shows the word unofficial at every width).
- Header: wordmark, page tabs (the current location is shown by weight and underline), language, display theme, account. On phones, at most two rows (row 1: wordmark and account; row 2: tabs, and language and theme).
- Before login: on the left, a heading, an explanation, FLOP's current state, and one primary button (create a secret key and get started). People who already have a key start from a subdued button. On the right, four numbered steps to the first answer (only the first has an orange plate). Below that, three key points.
- Setup steps: three steps: key -> $FLOP -> credits. Plate states: current (orange) / upcoming (outline only) / done (✓ and green) / failed (! and crimson). Also shown by short text at the right end, and the reason for a failure is shown inside that step with a crimson left line.
- Chat body: history in the sidebar, the conversation on the right. At the top, the payment source state (BudgetBar): the remaining number (large, aligned digits, small unit), a meter with ticks, expiry, count and model. The $FLOP balance and the payment method open under "Details" (on both phones and PCs). The input box is large and the primary button is "Ask". Under the text, a toolbar row: the tools switch on the left (a chip, "Tools"; on: filled with ink and a check; off: an outline in muted text; unavailable: dimmed, and pressing it says why), the send button on the right. The input box stays at the bottom of the screen (the conversation scrolls above it); with the software keyboard up on a short screen, the top bar, the payment bar and the note under the input give way.
- Guide: a single column of body width (around 40rem). On wide screens, a table of contents on the left (sticks to the screen). A thick rule at the head of each section. "About this site" is a surface with a dark edge so that the author, position and contact are not buried.
- Footer: the key points first (independent tool, not affiliated, the key is not sent, about this site, source, commit). The long lists of destinations and stored items are folded into `<details>`.
- Login dialog: the content switches by step. Only the two steps of creating a key (save -> confirm) show the current position. Only the one irreversible point (if lost, nobody can restore it) is written strongly. The promise "this site does not hold your key" is shown every time on a surface with a dark edge. When closed, focus returns to the button that opened it (the standard `<dialog>` behavior).

## Motion

Only responses to user actions: 1px at the moment a button is pressed, the loading mark while something is awaited, a toast sliding in by 6px, and the phone drawer sliding open. No appear animations when the page opens and no hover lift. Stopped under `prefers-reduced-motion`.

## Size

- Touch targets are 44px or more (buttons, links, toggles, tabs, inputs).
- No horizontal overflow at 360px, 390px and 1280px. So that it does not break at 200% zoom either, widths are handled with `minmax(0, 1fr)` and wrapping.

## What not to do

- Do not use another third-party site's wording, phrasing of structure, fonts or colors. Do not use FLOP Labs' logo, colors (navy, cyan) or typefaces (Space Mono), its pixel-grid lettering, an octagon chip or a rabbit. Do not remove the "not affiliated" notice.
- Do not use yellow (especially combined with a near-black ground).
- Do not use glow effects, neon, decorative gradients, countdowns, words like "right now", "claim" or "get it free", excessive rounded corners and drop shadows, coin or 3D pictures, or a bare "Connect" button. A wallet is offered only by name, as one of the ways in ("Use Talisman"; 2026-11-25).
- Do not line up cards with the same rounded corners and same shadow (a border is only for showing a difference in meaning).

## Terminology (2026-11-12)

- What the gateway gives is "credits" (the remainder is "Credit balance"). The user's money is "$FLOP in your account" (the remainder is "$FLOP balance"). "Wallet" names only an outside app the user brings (Talisman, SubWallet, polkadot{.js}) as a way into their account; their money is still "$FLOP in your account" (2026-11-25; until then "wallet" was not used at all). Which network it is shown by the band and the balance plate (the i18n key `net.name`). When we move to testnet, change `net.name`.
- Write what happens when pressed ("Ask", not "Send"). The same action has the same name throughout the flow.

## Ways in (2026-11-25)

- The account dialog's views are lists of menu rows (hairlines between rows, the name in bold, one plain line under it), not pairs of buttons. The first view has two rows, "Create a new key" and "Use a wallet or key you have", with the stored passkey or the last wallet above them when there is one; the second lists each wallet found ("Use Talisman", or "Use a wallet extension" when none) and "Enter your secret key". The row this browser is most likely to use (passkey, then the last wallet, else the new key; in the second view, the first wallet, else the secret key) gets the orange edge on the tinted ground. No way in hides as a text link.
- One dialog for every view (`.dlg`): a back arrow in the header when there is a previous view, × always; on phones it is a bottom sheet that scrolls inside. Dialogs are never stacked.
- While a wallet is asked, the view says what to do in the wallet's window; after 4 s it adds where to find the window (toolbar icon, unlock). Waiting has no time limit; "Stop" ends it.

## Handling of states

- When the model on FLOP's side does not respond (2026-11-13): the error stays under the answer, and the state stays in the bar's model field as a small crimson line. The input box stays pressable, and the placeholder says "you can still try sending". It disappears on success.
- Model section (2026-11-23, reworked the same day): the receive step first lists every live model like a spec sheet: one row each with hairlines between rows, the model's name (vendor part muted) on the left, a plate on the right edge saying what the model can serve in the words of the choice below ("Supports With tools" or "Simple only"; not "Tools / No tools", which needs tool-use knowledge, and not the bare choice name, which would read as "this model is what that choice gets": the credits cannot name a model), and the per-request limits under the name in aligned digits. The list is information only; it is never styled as a choice. The choice follows under its own "Chat type" label.
- Chat type (2026-11-13; renamed With tools on 2026-11-23): in the receive step, two choices (Simple, With tools) are placed side by side (vertically on phones). The chosen one has the orange edge on the tinted ground (since 2026-11-24), and the one that cannot be chosen has a dotted line and a reason. Because the choice cannot be undone, no default is set, and the receive button cannot be pressed until one is chosen.
- Send to (2026-11-24, direct payment only; compacted the same day): in the composer bar, beside the tools switch, a quiet button names where the next channel goes ("Automatic" or a miner, with the id of the miner in use) and opens a panel above it, like the model picker of other AI chat apps: menu rows with a check on the picked one, each miner's model and free seats ("15 of 16 seats free", "Full", "Can't reach it") and the author disclosure. Seats are labelled as an estimate from the chain. Under the input, one meta line keeps the caps, who runs the miners (and the author's involvement) and the privacy note on screen before every send.
- Copy (2026-11-24): every explanation is one or two short sentences with the point first. A card says who pays and who picks the miner; details go behind "How paying directly works".
- Tool log (2026-11-13): a small row with a thin border above the answer ("Search: … 2 results"). When opened, it shows the result headings as links. It does not show the body or a summary.
