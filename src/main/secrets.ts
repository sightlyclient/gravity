import type { Settings } from '@shared/settings';

/**
 * Credentials kept in settings.json. They are blanked in exported settings and are never taken from an
 * imported file, so sharing or restoring a settings file cannot leak or overwrite them. New credentials
 * go in this list and nowhere else.
 */
export const SECRET_PATHS: readonly (readonly [keyof Settings, string])[] = [
  ['metadata', 'tmdbKey'],
  ['metadata', 'openSubtitlesKey'],
  ['metadata', 'openSubtitlesUser'],
  ['metadata', 'openSubtitlesPass']
];

type Bag = Record<string, Record<string, unknown> | undefined>;

export function redactSecrets(settings: Settings): Settings {
  const out = structuredClone(settings) as unknown as Bag;
  for (const [group, key] of SECRET_PATHS) if (out[group]) out[group]![key] = '';
  return out as unknown as Settings;
}

/** Copy the local credentials over whatever an imported file contained. */
export function restoreSecrets(imported: Settings, local: Settings): Settings {
  const next = imported as unknown as Bag;
  const mine = local as unknown as Bag;
  // A file without the group (or with junk in its place) must not fall back to the empty defaults.
  for (const [group, key] of SECRET_PATHS) {
    const g = next[group];
    if (!g || typeof g !== 'object' || Array.isArray(g)) next[group] = {};
    next[group]![key] = mine[group]?.[key] ?? '';
  }
  return imported;
}

/** A settings patch from the renderer, minus any new program path. Clearing back to automatic is allowed. */
export function withoutProgramPaths<T extends { ffmpeg?: { path?: unknown; ffprobePath?: unknown } }>(patch: T): T {
  if (!patch?.ffmpeg) return patch;
  const ffmpeg = Object.fromEntries(Object.entries(patch.ffmpeg).filter(([, v]) => v === ''));
  return { ...patch, ffmpeg };
}
