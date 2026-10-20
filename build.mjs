// Bundles the extension into dist/ (load that folder via chrome://extensions → "Load unpacked").
import { context } from 'esbuild';
import { watch as watchFiles } from 'node:fs';
import { cp, mkdir, rm } from 'node:fs/promises';

const watch = process.argv.includes('--watch');
const STATIC = ['manifest.json', 'popup.html', 'icons'];
const copyStatic = () => Promise.all(STATIC.map((file) => cp(`src/${file}`, `dist/${file}`, { recursive: true })));

await rm('dist', { recursive: true, force: true });
await mkdir('dist');
await copyStatic();

const common = { bundle: true, minify: !watch, sourcemap: watch, target: 'chrome120', outdir: 'dist', logLevel: 'info' };
const builds = await Promise.all([
  // The service worker and the popup are ES modules; content scripts can't be.
  context({ ...common, entryPoints: ['src/background.js', 'src/popup.js'], format: 'esm' }),
  context({ ...common, entryPoints: ['src/content.js'], format: 'iife' }),
]);

if (watch) {
  await Promise.all(builds.map((b) => b.watch()));
  // esbuild watches the scripts; the files it doesn't bundle are copied again when they change (once per burst
  // of change events, so that copies don't overlap).
  let timer;
  watchFiles('src', { recursive: true }, (event, file) => {
    if (!STATIC.some((name) => file?.startsWith(name))) return;
    clearTimeout(timer);
    timer = setTimeout(() => copyStatic().catch((err) => console.error(err.message)), 100);
  });
} else {
  await Promise.all(builds.map((b) => b.rebuild()));
  await Promise.all(builds.map((b) => b.dispose()));
}
