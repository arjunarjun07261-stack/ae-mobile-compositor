import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DIST_DIR = join(ROOT_DIR, 'dist');
const ANDROID_ASSETS_DIR = join(ROOT_DIR, 'mobile', 'android', 'app', 'src', 'main', 'assets', 'public');

const BROWSER_DIRS = ['src/engine', 'src/shaders', 'src/renderer', 'src/ui'];

async function collectTsFiles(relDir: string): Promise<string[]> {
  const absDir = join(ROOT_DIR, relDir);
  const entries = await readdir(absDir, { withFileTypes: true });
  const out: string[] = [];
  for (const e of entries) {
    const rel = join(relDir, e.name);
    if (e.isDirectory()) {
      out.push(...(await collectTsFiles(rel)));
    } else if (e.isFile() && e.name.endsWith('.ts')) {
      out.push(rel);
    }
  }
  return out;
}

export async function buildWebBundle(): Promise<{ filesWritten: number; distDir: string; androidAssetsDir: string }> {
  await rm(DIST_DIR, { recursive: true, force: true });
  await mkdir(DIST_DIR, { recursive: true });

  const tsFiles: string[] = [];
  for (const dir of BROWSER_DIRS) {
    tsFiles.push(...(await collectTsFiles(dir)));
  }

  let filesWritten = 0;
  for (const relTs of tsFiles) {
    const srcPath = join(ROOT_DIR, relTs);
    const tsCode = await readFile(srcPath, 'utf8');
    const stripped = stripTypeScriptTypes(tsCode, { mode: 'strip' });
    // Rewrite .ts ESM specifier extensions to .js for static/WebView hosting
    const rewritten = stripped.replace(/((?:from|import)\s+['"][^'"]+)\.ts(['"])/g, '$1.js$2');

    const outRel = relTs.replace(/\.ts$/, '.js');
    const outPath = join(DIST_DIR, outRel);
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, rewritten, 'utf8');
    filesWritten += 1;
  }

  const html = await readFile(join(ROOT_DIR, 'index.html'), 'utf8');
  const rewrittenHtml = html.replace(
    'src="/src/ui/studioApp.ts"',
    'src="./src/ui/studioApp.js"'
  );
  await writeFile(join(DIST_DIR, 'index.html'), rewrittenHtml, 'utf8');
  filesWritten += 1;

  // Sync static bundle straight into Android WebView assets/public
  await rm(ANDROID_ASSETS_DIR, { recursive: true, force: true });
  await mkdir(dirname(ANDROID_ASSETS_DIR), { recursive: true });
  await cp(DIST_DIR, ANDROID_ASSETS_DIR, { recursive: true });

  return {
    filesWritten,
    distDir: relative(ROOT_DIR, DIST_DIR),
    androidAssetsDir: relative(ROOT_DIR, ANDROID_ASSETS_DIR),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await buildWebBundle();
  console.log(`Built ${result.filesWritten} web assets -> ${result.distDir}/ and synced to ${result.androidAssetsDir}/`);
}
