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
const packagesDir = path.join(rootDir, 'packages');
const scopeDir = path.join(rootDir, 'node_modules', '@dainas');

fs.mkdirSync(scopeDir, { recursive: true });

for (const pkgName of ['design-tokens', 'shared-types', 'cloud-sdk', 'nextcloud-provider', 'ui']) {
  const srcPkgDir = path.join(packagesDir, pkgName);
  const destPkgDir = path.join(scopeDir, pkgName);
  cleanDirectory(destPkgDir);
  fs.mkdirSync(destPkgDir, { recursive: true });

  fs.copyFileSync(path.join(srcPkgDir, 'package.json'), path.join(destPkgDir, 'package.json'));

  const distSrc = path.join(srcPkgDir, 'dist');
  if (fs.existsSync(distSrc)) {
    copyDirectory(distSrc, path.join(destPkgDir, 'dist'));
  }
  const srcFolder = path.join(srcPkgDir, 'src');
  if (fs.existsSync(srcFolder)) {
    copyDirectory(srcFolder, path.join(destPkgDir, 'src'));
  }
}

console.log('Synchronized internal @dainas/* packages into node_modules/@dainas/ without symlinks.');
