// Checks the conventions in AGENTS.md and apps/ios/AGENTS.md that a script can.
// Each rule names itself in its failure. Grandfathered files sit in
// scripts/lint-exemptions.json with a reason; delete the entry when the file is fixed.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const exemptions = JSON.parse(readFileSync(path.join(app, 'scripts/lint-exemptions.json'), 'utf8'));
const platformFile = /\.(web|native|ios|android)\.tsx?$/;
// the values Android knows for accessibilityRole; it closes the whole app over any other one
const androidRoles = ['none', 'button', 'dropdownlist', 'togglebutton', 'link', 'search', 'image', 'imagebutton', 'keyboardkey', 'text', 'adjustable', 'summary', 'header', 'alert', 'checkbox', 'combobox', 'menu', 'menubar', 'menuitem', 'progressbar', 'radio', 'radiogroup', 'scrollbar', 'spinbutton', 'switch', 'tab', 'tabbar', 'tablist', 'timer', 'list', 'grid', 'pager', 'scrollview', 'horizontalscrollview', 'viewgroup', 'webview', 'drawerlayout', 'slidingdrawer', 'iconmenu', 'toolbar'];
const restrictedRoles = ['tab', 'tablist', 'tabpanel', 'combobox', 'listbox', 'option', 'slider', 'adjustable', 'dialog', 'menu', 'menuitem', 'radiogroup', 'switch'];

function walk(dir) {
  return readdirSync(path.join(app, dir)).flatMap(entry => {
    const file = path.join(dir, entry);
    if (statSync(path.join(app, file)).isDirectory()) return walk(file);
    return /\.tsx?$/.test(entry) ? [file] : [];
  });
}

function importsOf(source) {
  return [...source.matchAll(/(?:import|export)\s[^;]*?from\s+'([^']+)'|import\('([^']+)'\)|require\('([^']+)'\)/g)]
    .map(match => match[1] ?? match[2] ?? match[3]);
}

function exempt(rule, file) {
  return Boolean(exemptions[rule]?.[file]);
}

const files = [...walk('src'), ...walk('app')];
const problems = [];
const report = (rule, file, message) => { if (!exempt(rule, file)) problems.push(`${rule}: ${file}: ${message}`); };

for (const file of files) {
  const source = readFileSync(path.join(app, file), 'utf8');
  const imports = importsOf(source);
  const shared = !platformFile.test(file);

  if (file.startsWith('app/')) {
    for (const target of imports) {
      if (/\/src\/(pds|jam-connection|storage|[\w-]*-storage)$/.test(target)) report('route-boundaries', file, `route files compose screens; move the ${path.basename(target)} call into src/`);
    }
  }

  if (shared) {
    for (const target of imports) {
      if (/\.(web|native|ios|android)$/.test(target)) report('platform-seams', file, `imports ${target} directly; import the base name and let the bundler pick the platform file`);
    }
    if (/(?<![\w.])(document|window|localStorage|sessionStorage|navigator)\.\w/.test(source)) {
      report('platform-seams', file, 'touches a browser global in shared code; keep the API in web');
    }
  }

  for (const match of source.matchAll(/(?<![[\w])(?:accessibilityRole|role)=\{?['"]([a-z]+)['"]/g)) {
    if (restrictedRoles.includes(match[1])) report('hand-rolled-roles', file, `role "${match[1]}" by hand; reuse the shared control or add one under src/behaviors/`);
  }

  for (const match of source.matchAll(/accessibilityRole(?:=|:\s*)\{?['"]([a-z]+)['"]/g)) {
    if (!androidRoles.includes(match[1])) report('android-roles', file, `accessibilityRole "${match[1]}" crashes Android; use role="${match[1]}" instead`);
  }

  if (imports.includes('expo-file-system')) {
    for (const match of source.matchAll(/^.*\.(copy|move)\(.*$/gm)) {
      if (!/\b(await|return)\b|\.then\(/.test(match[0])) report('fs-sync', file, `${match[1]}() returns a promise in expo-file-system; await it or use ${match[1]}Sync()`);
    }
  }

  if (file !== 'src/audio-output.ts' && /\buseAudioPlayer\(/.test(source)) {
    report('audio-session', file, 'creates a player with useAudioPlayer; use useOutputPlayer() so a locked phone keeps playing the queue');
  }

  if (/<TextInput\b(?![^>]*editable=\{false\})/.test(source) && !/fontSize: inputFontSize\(/.test(source)) {
    report('input-zoom', file, 'renders a TextInput without inputFontSize(); iOS Safari zooms into text fields under 16px');
  }
  for (const match of source.matchAll(/<Field\b[^>]*fontSize/g)) report('input-zoom', file, 'sets a font size on Field; Field keeps typing at 16px or more so iOS Safari does not zoom');

  for (const match of source.matchAll(/<(\w+)\b[^<>]*>\{\s*([\w.]*(?:metadata\.description|\.bio|prose|comment\.text))\s*\}<\/\1>/g)) {
    if (match[1] !== 'Prose') report('copyable-words', file, `<${match[1]}> renders ${match[2]}; render words people wrote in <Prose> so a long-press copies them`);
  }

  for (const match of source.matchAll(/(?:^[ \t]*\/\/.*\n){4,}/gm)) {
    const line = source.slice(0, match.index).split('\n').length;
    report('comment-length', file, `comment block at line ${line} runs past three lines; rationale goes in the PR or docs`);
  }
}

for (const [rule, entries] of Object.entries(exemptions)) {
  for (const file of Object.keys(entries)) {
    try { statSync(path.join(app, file)); } catch { problems.push(`lint-exemptions: ${rule}: ${file} no longer exists; remove its entry`); }
  }
}

if (problems.length) {
  console.error(problems.join('\n'));
  console.error(`\n${problems.length} problem${problems.length === 1 ? '' : 's'}. Rules and fixes: apps/ios/contributing/README.md#lint`);
  process.exitCode = 1;
} else {
  console.log(`checked ${files.length} files`);
}
