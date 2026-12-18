// Packaging on Windows: the right route per project kind, scripts that are well formed, and macOS-only kinds refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detect } from '../engine/packaging.ts';
import { scaffoldWindows } from '../engine/packaging-win.ts';
import { packagingGuide } from '../engine/chat.ts';

const proj = (files: Record<string, string>) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cruz-pkgwin-it's "));
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), c);
  }
  return dir;
};

/** Cheap PowerShell sanity: balanced braces/parens and quotes per line, no "$name:" scope mistakes. */
function psLint(script: string) {
  let depth = 0;
  for (const [i, raw] of script.split(/\r?\n/).entries()) {
    const line = raw.replace(/#.*$/, (m) => (/(['"]).*#/.test(raw) ? m : ''));
    if (line.trim().startsWith('#')) continue;
    const singles = (line.replace(/''/g, '').match(/'/g) ?? []).length;
    assert.equal(singles % 2, 0, `unbalanced ' on line ${i + 1}: ${raw}`);
    const doubles = (line.replace(/`"/g, '').replace(/'[^']*'/g, '').match(/"/g) ?? []).length;
    assert.equal(doubles % 2, 0, `unbalanced " on line ${i + 1}: ${raw}`);
    for (const m of line.matchAll(/"[^"]*"/g)) assert.doesNotMatch(m[0], /\$(?!env:)[A-Za-z_]\w*:/, `"$x:" in a string on line ${i + 1}: ${raw}`);
    depth += (line.match(/[{(]/g) ?? []).length - (line.match(/[})]/g) ?? []).length;
  }
  assert.equal(depth, 0, 'unbalanced braces');
}

test('web, Electron, Tauri, Python, Go, Rust and CLI projects get a Windows build script', () => {
  const kinds: [Record<string, string>, RegExp][] = [
    [{ 'index.html': '<h1>hi</h1>' }, /electron-builder --config packaging\/electron\/electron-builder\.yml --win nsis zip/],
    [{ 'package.json': JSON.stringify({ name: 'viteapp', version: '2.0.0', devDependencies: { vite: '5' } }) }, /Run npm run build[\s\S]*--win nsis zip/],
    [{ 'package.json': JSON.stringify({ name: 'el', devDependencies: { electron: '30' } }) }, /Run npx electron-builder --win nsis zip/],
    [{ 'package.json': JSON.stringify({ name: 't' }), 'src-tauri/tauri.conf.json': '{}' }, /tauri build --bundles nsis/],
    [{ 'main.py': 'print(1)', 'requirements.txt': '' }, /PyInstaller --noconfirm --windowed[\s\S]*make-installer\.ps1/],
    [{ 'go.mod': 'module x', 'main.go': 'package main' }, /go build -o[\s\S]*Compress-Archive/],
    [{ 'Cargo.toml': '[package]' }, /cargo build --release[\s\S]*Compress-Archive/],
    [{ 'package.json': JSON.stringify({ name: 'tool', bin: { tool: 'x.js' } }) }, /npm pack/],
  ];
  for (const [files, want] of kinds) {
    const dir = proj(files);
    const r = scaffoldWindows(dir, { name: "Bob's App" });
    const script = fs.readFileSync(path.join(dir, 'packaging', 'build-installer.ps1'), 'utf8');
    assert.match(script, want, `${r.detection.kind}`);
    assert.match(script, /\r\n/, 'CRLF line endings');
    assert.match(script, /\$AppName = 'Bobs App'/);
    psLint(script);
    psLint(fs.readFileSync(path.join(dir, 'packaging', 'make-installer.ps1'), 'utf8'));
    assert.ok(fs.existsSync(path.join(dir, 'packaging', 'make-installer.iss')));
    assert.ok(r.files.includes('packaging/build-installer.ps1'));
    assert.match(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), /dist\//);
    if (/electron/.test(script)) assert.match(fs.readFileSync(path.join(dir, 'packaging', 'electron', 'electron-builder.yml'), 'utf8'), /win:\s+target:\s+- target: nsis/);
  }
});

test('macOS-only projects are refused on Windows; detection follows the target', () => {
  const dir = proj({ 'Package.swift': '// swift' });
  assert.equal(detect(dir, 'windows').supported, false);
  assert.equal(detect(dir, 'mac').supported, true);
  assert.throws(() => scaffoldWindows(dir), /only be packaged on a Mac/);
  const web = proj({ 'index.html': 'x' });
  assert.match(detect(web, 'windows').route, /setup\.exe/);
  assert.match(detect(web, 'mac').route, /\.dmg/);
  assert.equal(detect(web, 'windows').hasPackaging, false);
  scaffoldWindows(web);
  assert.equal(detect(web, 'windows').hasPackaging, true);
});

test('the packaging guide matches the system', () => {
  assert.match(packagingGuide('make an installer for this', 'win32'), /Packaging an app for Windows/);
  assert.match(packagingGuide('package it as a dmg', 'darwin'), /macOS \.dmg/);
  assert.equal(packagingGuide('what is 2+2', 'win32'), '');
});
