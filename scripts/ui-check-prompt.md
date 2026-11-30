# UI check (an AI looks at the screens and evaluates them; stage 3 of docs/verification.md)

You verify the UX of FLOP AI Chat, a Japanese and English site for trying inference on the FLOP Network devnet.
The attached images are real screens captured with Playwright. External requests are mocked, which reproduces states on the FLOP side (credits cannot be received, the faucet limit, and so on).
File names are `<lang>-<width>-<scheme>-<number>-<state>.png` (the keyboard and landscape variants are the `keyboard` / `landscape` states of `e2e/tour.spec.ts`). You may read `ChatApp.tsx` and `components/` (the screens), `ui.ts`, `en.ts` and `ja.ts` (the en / ja strings) and `verification.md` in the working directory as needed. Do not read any other file.

## States

1. loggedout-refused: before login. FLOP clearly refuses the with-search credits
2. loggedout-unknown: before login. The FLOP-side status could not be checked (timeout)
3. setup-faucet-wait: just after login. The faucet refused because of its limit (estimated wait time, same network)
4. setup-tools-refused: the faucet is done. With-search is refused and cannot be pressed. Simple can be chosen
5. ready-model-unlisted: after the credits were received. The model is not in the current list

## Viewpoints (in each state, list only what is clearly a problem)

1. Can a first-time user tell what is happening now and what to do next? Are there dead ends?
2. Is it clear whose problem it is (the FLOP side or the user's action)? Does the screen convey what has not been lost (key, $FLOP, credits)?
3. Before an irreversible action (choosing the type, a one-time claim), is what the user needs to know visible?
4. Does it describe "unknown" as "stopped"? Does it promise anything that cannot be promised?
5. Do the English and Japanese mean the same? Is the Japanese natural (です・ます style, a half-width space between alphanumerics and Japanese text)?
6. On a phone width, is anything broken, overflowing or overlapping? In dark mode, are there unreadable colors or insufficient contrast?
7. Sentences so long that they will not be read, repetition of the same thing, too much or too little emphasis
8. When there are images that correspond to a phone software keyboard (`*-keyboard-*`; the screen height reduced by 43%): are the input field and send button (or the key input field and the primary button) visible, can the dialog be reached by scrolling, are important warnings or the previous message hidden by the height of the keyboard and unreadable, is the screen cut off midway as if it jumped? For landscape (`*-landscape-*`), look for things like an input field too small to show a sentence, or a header that takes most of the screen
9. Near the secret key input field, can the notice "do not save it even if asked to" be read? Is it so long that the primary button falls off the screen?

## Output (in English, no preamble)

- For each problem: severity (high, medium, low) / image file name / what the problem is / effect on the user / suggested fix (for text, proposals in both en and ja)
- In descending order of severity. For a state with no problem, write "No problem" in one line
- At the end, an overall evaluation in 3 lines or fewer
