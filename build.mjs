import { build } from 'esbuild';
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';

const dir = new URL('./dist/', import.meta.url);
await mkdir(dir, { recursive: true });
const server = await build({
  entryPoints: ['src/server.mjs'], outfile: 'dist/server.cjs', bundle: true, metafile: true,
  platform: 'node', target: 'node20', format: 'cjs',
  external: ['cpu-features', '*.node', './keyring/index.cjs'],
});
const view = await build({
  entryPoints: ['ui/dashboard.mjs'], bundle: true, write: false, metafile: true,
  platform: 'browser', format: 'iife', target: 'es2022', minify: true, legalComments: 'none',
});
const [template, css] = await Promise.all([
  readFile(new URL('./ui/index.html', import.meta.url), 'utf8'),
  readFile(new URL('./ui/dashboard.css', import.meta.url), 'utf8'),
]);
const script = view.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const html = template.replace('/* DASHBOARD_CSS */', () => css).replace('/* DASHBOARD_JS */', () => script);
await writeFile(new URL('dashboard.html', dir), html);

const packages = new Set();
for (const bundle of [server, view]) {
  for (const file of Object.keys(bundle.metafile.inputs)) {
    const parts = file.split('/');
    const index = parts.lastIndexOf('node_modules');
    if (index < 0) continue;
    const count = parts[index + 1].startsWith('@') ? 2 : 1;
    packages.add(parts.slice(0, index + 1 + count).join('/'));
  }
}
const notices = await Promise.all([...packages].sort().map(async (path) => {
  const pkgDir = new URL(`./${path}/`, import.meta.url);
  const manifest = JSON.parse(await readFile(new URL('package.json', pkgDir), 'utf8'));
  const files = (await readdir(pkgDir)).filter((name) => /^(?:licen[cs]e|copying|notice)(?:$|[-.])/i.test(name));
  const licenses = await Promise.all(files.sort().map((name) => readFile(new URL(name, pkgDir), 'utf8')));
  return `${manifest.name} ${manifest.version}\n\n${licenses.join('\n\n') || manifest.license || ''}`;
}));
await writeFile(new URL('THIRD-PARTY-NOTICES.txt', dir), notices.join('\n\n-----\n\n'));

const keyringModules = new URL('./node_modules/@napi-rs/', import.meta.url);
const keyringDir = new URL('keyring/', dir);
await rm(keyringDir, { recursive: true, force: true });
await mkdir(keyringDir);
await copyFile(new URL('keyring/index.js', keyringModules), new URL('index.cjs', keyringDir));
await copyFile(new URL('keyring/LICENSE', keyringModules), new URL('LICENSE', keyringDir));
for (const folder of await readdir(keyringModules)) {
  if (!folder.startsWith('keyring-')) continue;
  const nativeDir = new URL(`${folder}/`, keyringModules);
  const target = folder.slice('keyring-'.length);
  await copyFile(new URL(`keyring.${target}.node`, nativeDir), new URL(`keyring.${target}.node`, keyringDir));
  await copyFile(new URL('LICENSE.third-party.md', nativeDir), new URL(`LICENSE.${target}.md`, keyringDir));
}
