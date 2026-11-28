import fs from 'node:fs';
import path from 'node:path';

function cleanDirectory(dirPath) {
  if (!fs.existsSync(dirPath)) return;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      cleanDirectory(full);
      fs.rmdirSync(full);
    } else {
      fs.unlinkSync(full);
    }
  }
}

function copyDirectory(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, entry.name);
    const dest = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDirectory(src, dest);
    } else if (entry.isFile()) {
      fs.copyFileSync(src, dest);
    }
  }
}

const rootDir = path.resolve(import.meta.dirname, '..');
const webBrowserDist = path.join(rootDir, 'apps', 'web', 'dist', 'browser');
const fallbackWebDist = path.join(rootDir, 'apps', 'web', 'dist');
const targetDist = path.join(rootDir, 'dist');

const sourceDir = fs.existsSync(webBrowserDist) ? webBrowserDist : fallbackWebDist;
if (!fs.existsSync(sourceDir)) {
  throw new Error(`Angular web build output not found at ${sourceDir}`);
}

cleanDirectory(targetDist);
copyDirectory(sourceDir, targetDist);
console.log(`Copied static Angular production bundle from ${sourceDir} to ${targetDist}`);
