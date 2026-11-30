// Renders scripts/og-source.html to public/og.png (1200x630) once. Run: node scripts/render-og.mjs
// Uses the Playwright already in devDependencies; PW_CHANNEL=chrome if the bundled browser is absent.
import { chromium } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const src = fileURLToPath(new URL('./og-source.html', import.meta.url));
const out = fileURLToPath(new URL('../public/og.png', import.meta.url));
const browser = await chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {});
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.goto('file://' + src);
await page.evaluate('document.fonts.ready');
await page.screenshot({ path: out, clip: { x: 0, y: 0, width: 1200, height: 630 } });
await browser.close();
