// Motion timing lives in core/src/motion: springs (snap, settle, soft), fades and feedback. Web reads them as CSS
// custom properties from web/src/lib/motion.css (written from core by `--write`) and through web/src/lib/motion.ts;
// iOS through app/src/motion.ts. This fails on a raw curve or spring config anywhere else, and on a stale motion.css.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { motionCssVars, springs } from '../core/src/motion/springs.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const cssFile = 'web/src/lib/motion.css';

function css() {
  const vars = Object.entries(motionCssVars()).map(([name, value]) => `\t${name}: ${value};`).join('\n');
  const still = Object.keys(springs).map(name => `\t\t--spring-${name}-ms: 0ms;`).join('\n');
  return `/* written by \`bun run check:motion --write\` from core/src/motion/springs.ts; do not edit */\n:root {\n${vars}\n}\n` +
    `/* reduced motion: every movement lands at once; fades stay, so morphs become crossfades */\n` +
    `@media (prefers-reduced-motion: reduce) {\n\t:root {\n${still}\n\t}\n}\n`;
}

if (process.argv.includes('--write')) {
  writeFileSync(path.join(root, cssFile), css());
  console.log(`wrote ${cssFile}`);
  process.exit(0);
}

const owners = new Set(['core/src/motion/springs.ts', 'core/src/motion/morph.ts', cssFile, 'web/src/lib/motion.ts', 'app/src/motion.ts']);
const rules = [
  [/cubic-bezier\(/, 'raw cubic-bezier: use var(--spring-*) / var(--feedback) or springCss()'],
  [/from 'svelte\/easing'/, 'svelte/easing: use springEase() from $lib/motion'],
  [/Easing\.(bezier|cubic|quad|sin|exp|back|elastic|bounce|poly|circle)\b/, 'React Native Easing curve: use motion.ts timing()/spring()'],
  [/\b(stiffness|damping|bounciness|tension|friction)\s*:\s*[\d.]/, 'literal spring config: use a core spring'],
  [/\bspeed\s*:\s*[\d.]+\s*,\s*bounciness/, 'literal spring config: use a core spring'],
  [/matchMedia\(\s*'\(prefers-reduced-motion/, 'reduced motion: use reducedMotion() from $lib/motion'],
];
// file → which rules it may break, and why.
const allowed = new Map([
  ['web/src/lib/ui/JobPill.svelte', [/./, 'the upload pill finish is moving onto core/motion in its own change']],
  ['app/src/JobPill.tsx', [/./, 'the upload pill finish is moving onto core/motion in its own change']],
]);

function filesIn(directory) {
  return readdirSync(path.join(root, directory), { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : filesIn(file);
    return /\.(svelte|tsx?|css|html)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [file] : [];
  });
}

const failures = [];
for (const file of ['web/src', 'app/src', 'app/app', 'core/src'].flatMap(filesIn)) {
  if (owners.has(file)) continue;
  readFileSync(path.join(root, file), 'utf8').split('\n').forEach((line, index) => {
    for (const [pattern, why] of rules) {
      if (!pattern.test(line)) continue;
      if (allowed.get(file)?.[0].test(why)) continue;
      failures.push(`${file}:${index + 1}: ${why}`);
    }
  });
}
if (readFileSync(path.join(root, cssFile), 'utf8') !== css()) failures.push(`${cssFile} is stale: run bun run check:motion --write`);

if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log('motion timing comes from core/src/motion');
