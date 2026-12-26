#!/usr/bin/env node
// Renders build/icon.svg to the PNG sizes electron-builder (and the Linux window) expect.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import sharp from 'sharp';

const full = readFileSync(resolve('build/icon.svg'));
// Fine rings turn to mush at taskbar sizes, so 48px and below use the three-ring drawing.
const small = readFileSync(resolve('build/icon-small.svg'));
const render = (size) => sharp(size <= 48 ? small : full, { density: 384 }).resize(size, size).png({ compressionLevel: 9 }).toBuffer();

for (const size of [1024, 512, 256]) {
  writeFileSync(resolve(`build/icon${size === 1024 ? '' : `-${size}`}.png`), await render(size));
}

// An .ico is a directory of images; Vista and later accept PNGs inside it.
const sizes = [16, 24, 32, 48, 64, 128, 256];
const images = await Promise.all(sizes.map(render));
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(1, 2); // type: icon
head.writeUInt16LE(sizes.length, 4);
let offset = head.length;
sizes.forEach((size, i) => {
  const at = 6 + 16 * i;
  head.writeUInt8(size % 256, at); // 0 means 256
  head.writeUInt8(size % 256, at + 1);
  head.writeUInt16LE(1, at + 4); // colour planes
  head.writeUInt16LE(32, at + 6); // bits per pixel
  head.writeUInt32LE(images[i].length, at + 8);
  head.writeUInt32LE(offset, at + 12);
  offset += images[i].length;
});
writeFileSync(resolve('build/icon.ico'), Buffer.concat([head, ...images]));
console.log('Wrote build/icon.png (1024), icon-512.png, icon-256.png, icon.ico');
