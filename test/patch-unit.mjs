// Test helper: how patches match and what a miss does, on small texts and on the real patch table.
//   node test/patch-unit.mjs <port dir> <scratch dir>
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [portDir, scratchDir] = process.argv.slice(2).map((path) => resolve(path));
rmSync(scratchDir, { recursive: true, force: true });
mkdirSync(scratchDir, { recursive: true });
const copy = join(scratchDir, 'patches-test.mjs');
writeFileSync(copy, `${readFileSync(join(portDir, 'lib', 'patches.mjs'), 'utf8')}\nexport { APP_PATCHES, RUNTIME_PATCHES, OFFICE_KIT_PATCHES, LEGACY_OFFICE_PATCHES, OPTIONAL, applyTo };\n`);
const { APP_PATCHES, RUNTIME_PATCHES, OFFICE_KIT_PATCHES, LEGACY_OFFICE_PATCHES, OPTIONAL, applyTo } = await import(pathToFileURL(copy).href);
const realError = console.error;

let failures = 0;
function check(name, good, detail = '') {
  if (!good) failures++;
  console.log(`${good ? 'PASS' : 'FAIL'}  ${name}${detail === '' ? '' : `  (${detail})`}`);
}

const FILE = 'file.js';
/** Runs one table over one text. Returns the text, what was skipped and any error. */
function attempt(text, patches, allPatches = false) {
  const root = join(scratchDir, 'tree');
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  if (text !== undefined) writeFileSync(join(root, FILE), text);
  const skipped = [];
  let error;
  console.error = () => {};
  try {
    applyTo(root, { [FILE]: patches }, skipped, allPatches);
  } catch (caught) {
    error = caught.message;
  }
  console.error = realError;
  return { text: existsSync(join(root, FILE)) ? readFileSync(join(root, FILE), 'utf8') : undefined, skipped, error };
}

let result = attempt('a();\nb(  1 );\nc();', [['b(  1 );', 'b(2);']]);
check('exact text is replaced', result.text === 'a();\nb(2);\nc();');

result = attempt('if (x) {\n\t\t\tgo();\n\t\t}', [['if (x) {\n\tgo();\n}', 'if (y) { go(); }']]);
check('the same code rewrapped still matches', result.text === 'if (y) { go(); }' && result.error === undefined);

result = attempt('call("a","b");', [['call("a", "b");', 'call("c");']]);
check('spacing removed by a bundler still matches', result.text === 'call("c");');

result = attempt('price = "$1";', [['price = "$1";', 'price = "$& $1 ${x}";']]);
check('a text replacement keeps its dollar signs as they are', result.text === 'price = "$& $1 ${x}";', result.text);

result = attempt('renamed();', [['original();', 'patched();']]);
check('a required patch that misses stops the build', result.error?.includes('not found') && result.text === 'renamed();', result.error);

result = attempt('twice(); twice();', [['twice();', 'once();']]);
check('a required patch that matches twice stops the build', result.error?.includes('ambiguous'), result.error);

result = attempt('twice(a); twice( a);', [['twice( a );', 'once();']]);
check('a loose match must be single too', result.error?.includes('ambiguous'), result.error);

result = attempt(undefined, [['anything', 'else']]);
check('a required patch on a file that is gone stops the build', result.error?.includes('the file is gone'), result.error);

result = attempt('keep(); renamed();', [['keep();', 'kept();'], ['original();', 'patched();', OPTIONAL]]);
check('an optional patch that misses is skipped, the rest still applies', result.text === 'kept(); renamed();' && result.skipped.length === 1 && result.error === undefined, result.skipped[0]);

result = attempt('twice(); twice();', [['twice();', 'once();', OPTIONAL]]);
check('an optional patch that matches twice changes nothing', result.text === 'twice(); twice();' && result.skipped.length === 1);

result = attempt(undefined, [['anything', 'else', OPTIONAL]]);
check('an optional patch on a file that is gone is skipped', result.skipped.length === 1 && result.error === undefined && result.text === undefined);

result = attempt('renamed();', [['original();', 'patched();', OPTIONAL]], true);
check('a package build stops at any miss', result.error?.includes('not found'), result.error);

result = attempt('value: 12px;', [[/value: (\d+)px;/u, 'value: calc($1px + 1px);', OPTIONAL]]);
check('a pattern fills in what it captured', result.text === 'value: calc(12px + 1px);', result.text);

result = attempt('value: 12px; value: 13px;', [[/value: (\d+)px;/u, 'no', OPTIONAL]]);
check('a pattern must match once too', result.skipped.length === 1 && result.text === 'value: 12px; value: 13px;');

// The real table.
const all = [...Object.entries(APP_PATCHES), ...Object.entries(RUNTIME_PATCHES)].flatMap(([file, patches]) => patches.map((patch) => ({ file, patch })));
const required = all.filter(({ patch }) => patch[2] !== OPTIONAL);
console.log(`The real table: ${required.length} required, ${all.length - required.length} optional`);
const menu = APP_PATCHES['lib/main.js'].filter(([find]) => String(find.source ?? find).includes('setApplicationMenu'));
check('one patch handles the application menu', menu.length === 1);
const today = 'Menu.setApplicationMenu(Menu.buildFromTemplate(process.platform === "win32" ? devToolsItems : [{';
result = attempt(today, menu);
check('the menu patch fits the current release', result.text.includes('process.platform === "linux" ? [...devToolsItems, { role: "quit", visible: false }] : [{'), result.text.slice(60));
// As bundled from DeepSeek's main branch, apps/desktop/src/main.ts, commit 4214f86da3.
for (const master of ['Menu.setApplicationMenu(Menu.buildFromTemplate(process.platform === "win32" ? windowsDevToolsShortcuts : [{', 'Menu.setApplicationMenu(Menu.buildFromTemplate(process.platform === "win32"\n\t\t? windowsDevToolsShortcuts : [{']) {
  result = attempt(master, menu);
  check('the menu patch fits the code on DeepSeek\'s main branch', result.text?.includes('[...windowsDevToolsShortcuts, { role: "quit", visible: false }]') && result.skipped.length === 0, result.skipped[0] ?? '');
}
const safety = required.filter(({ patch }) => /--disable-sigusr1|token=|linux-updater|unsupported platform/u.test(String(patch[1])));
check('patches that keep the app safe or updatable stay required', safety.length >= 8, `${safety.length} of them`);

const titlebar = APP_PATCHES['lib/main.js'].filter(([find]) => String(find.source ?? find).includes('titleBarStyle') && String(find.source ?? find).includes('primary'));
check('one patch handles the main window title bar', titlebar.length === 1);
for (const sample of [
  '...process.platform === "win32" && primary ? {\n\t\t\ttitleBarStyle: "hidden",',
  '...process.platform === "win32" && primary ? {\n\t\t\tbackgroundColor: chromeFallbackFill(),\n\t\t\ttitleBarStyle: "hidden",',
]) {
  result = attempt(sample, titlebar);
  check('the titlebar patch fits old and rc5 code', result.text?.includes('process.platform === "linux") && primary') && result.skipped.length === 0, result.skipped[0] ?? '');
}

const sandboxRw = APP_PATCHES['dsh/node_modules/@deepseek-ai/dsh-sandbox-local/lib/index.js'].filter(([find]) => String(find.source ?? find).includes('readWrite'));
check('one patch handles sandbox readWrite roots', sandboxRw.length === 1);
for (const sample of [
  'const readWrite = ["/dev/null"];\n\tif (policy.mode === "workspace-write") readWrite.push("/tmp", policy.workspaceRoot);',
  'const readWrite = ["/dev/null"];\n\tif (policy.mode === "workspace-write") readWrite.push("/tmp", ...workspaceWritableRoots(policy));',
]) {
  result = attempt(sample, sandboxRw);
  check('the sandbox readWrite patch fits old and rc5 code', result.text?.includes('writableRoots(policy)') && result.skipped.length === 0, result.skipped[0] ?? '');
}

const officeKitPatches = Object.values(OFFICE_KIT_PATCHES)[0];
const officeKitSample = 'if (lstatSync(join(directory, name), { throwIfNoEntry: false }) !== void 0) throw new Error();\nreturn name === "@deepseek-ai/libreoffice-kit-wasm" ? manifest : unpackedPath(manifest);';
result = attempt(officeKitSample, officeKitPatches);
check('the dsh-office-kit patches rewrite probe and unpackedPath', result.text?.includes('!= null)') && result.text?.includes('return unpackedPath(manifest);') && !result.text?.includes('? manifest') && result.error === undefined, result.error ?? '');

result = attempt('already("linux");', [['already("darwin");', 'already("linux");', undefined, /already\("linux"\)/u]]);
check('a satisfied required patch passes without editing', result.text === 'already("linux");' && result.error === undefined, result.error ?? '');

result = attempt('still("win32");', [['already("darwin");', 'already("linux");', undefined, /already\("linux"\)/u]]);
check('an unsatisfied required patch still fails', result.error?.includes('not found'), result.error ?? '');

const policyPatch = APP_PATCHES['lib/main.js'].filter(([find]) => String(find.source ?? find).includes('desktop policy'));
const policyRc3 = 'if (process.platform !== "win32" && process.platform !== "darwin" && process.platform !== "linux" || process.arch !== "x64" && process.arch !== "arm64") throw new Error("desktop policy: unsupported platform");';
result = attempt(policyRc3, policyPatch);
check('the desktop policy patch accepts 0.3.0-rc.3 already-linux code', result.text === policyRc3 && result.error === undefined, result.error ?? '');

const launcherPatch = APP_PATCHES['dsh/node_modules/@deepseek-ai/node-addon-system/lib/index.js'];
const launcherRc3 = 'export function launcherPath() { return executable.replace(/\\.asar(?=[\\\\/])/u, ".asar.unpacked"); }';
result = attempt(launcherRc3, launcherPatch);
check('the launcherPath patch accepts 0.3.0-rc.3 already-unpacked code', result.text === launcherRc3 && result.error === undefined, result.error ?? '');

const mainSigusr1 = APP_PATCHES['lib/main.js'].filter(([, replace]) => String(replace).includes('--disable-sigusr1'));
const mainRc3 = 'if (process.execArgv.includes("--expose-internals")) {}\nconst child = spawn(this.node, [\n\t"--expose-internals",\n\t...inspectPort === void 0 ? [] : [],\n]);';
result = attempt(mainRc3, mainSigusr1);
check('the main inspectPort patch fits 0.3.0-rc.3', result.text?.includes('"--disable-sigusr1"') && result.error === undefined, result.error ?? '');

const hostSigusr1 = APP_PATCHES['dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/index.js'].filter(([, replace]) => String(replace).includes('--disable-sigusr1'));
const hostRc3 = 'packageManager: { command: process.execPath, args: ["--expose-internals", pnpm], env: {} }';
result = attempt(hostRc3, hostSigusr1);
check('the desktop-host pnpm patch fits 0.3.0-rc.3', result.text?.includes('"--disable-sigusr1"') && result.error === undefined, result.error ?? '');

const dshRc3 = 'case "$(uname -s)" in\n  Linux) executable="$resources/../deepseek-harness" ;;\nesac\nELECTRON_RUN_AS_NODE=1 exec "$executable" --expose-internals "$resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js" "$@"';
result = attempt(dshRc3, RUNTIME_PATCHES['cli/bin/dsh']);
check('the cli/bin/dsh patch fits 0.3.0-rc.3', result.text?.includes('exec "$executable" --disable-sigusr1 --expose-internals') && result.error === undefined, result.error ?? '');

rmSync(scratchDir, { recursive: true, force: true });
console.log(failures === 0 ? 'all pass' : `${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
