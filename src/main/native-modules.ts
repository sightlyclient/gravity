import { createRequire } from 'node:module';

const nodeRequire = createRequire(import.meta.url);

// sharp and @napi-rs/canvas are native and cost ~100 ms to load. They are required on first use, never at startup.
// sharp is a CommonJS function at runtime; its typings expose that function as the default export.
type Sharp = typeof import('sharp').default;
let sharpModule: Sharp | null = null;
let canvasModule: typeof import('@napi-rs/canvas') | null = null;

export function loadSharp(): Sharp {
  return (sharpModule ??= nodeRequire('sharp') as Sharp);
}

export function loadCanvas(): typeof import('@napi-rs/canvas') {
  return (canvasModule ??= nodeRequire('@napi-rs/canvas') as typeof import('@napi-rs/canvas'));
}
