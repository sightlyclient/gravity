import { app, BrowserWindow, powerMonitor, session, shell } from 'electron';
import { join } from 'node:path';
import { extOf, kindOfExt } from '@shared/formats';
import { Db } from './db/database';
import { PlaylistRepo } from './db/playlists';
import { LibraryRepo } from './db/repo';
import { StatsRepo } from './db/stats';
import { InsightsRepo } from './stats/insights';
import { registerIpc } from './ipc';
import { ArtService } from './library/art';
import { MetadataService } from './metadata/service';
import { OrganiseService } from './organise/service';
import { BulkRenameService } from './rename/service';
import { Indexer } from './library/indexer';
import { LibraryWatcher } from './library/watcher';
import { initLog, logger } from './log';
import { buildMenu } from './menu';
import { Ffmpeg } from './media/ffmpeg';
import { PlaybackService } from './media/playback-service';
import { SpriteService } from './media/sprites';
import { LrclibService } from './lyrics/lrclib';
import { SubtitleService } from './subtitles/opensubtitles';
import { CastService } from './cast/service';
import { PresenceArtwork } from './discord/artwork';
import { DiscordIpc } from './discord/ipc';
import { PresenceService } from './discord/service';
import { appPaths } from './paths';
import { installProtocol, registerScheme } from './protocol';
import { ComicReader } from './readers/comic';
import { PdfReader } from './readers/pdf';
import { ZipCache } from './readers/zip';
import { changedIn, SettingsStore } from './settings-store';
import { WindowManager } from './window';

const log = logger('main');
const devUrl = process.env.GRAVITY_DEV_URL ?? null;
const testMode = process.env.GRAVITY_TEST === '1';

// Tests and portable setups can relocate all app data.
if (process.env.GRAVITY_USER_DATA) app.setPath('userData', process.env.GRAVITY_USER_DATA);
app.setName('Gravity');
// Matches the installer's appId and the launcher's shortcuts, so a pinned icon and the open window share one taskbar button.
if (process.platform === 'win32') app.setAppUserModelId('app.gravity.mediaplayer');
registerScheme();

if (!testMode && !app.requestSingleInstanceLock()) {
  app.quit();
}

// Chromium switches that must be set before the app is ready. Settings are read early for this.
const earlySettings = new SettingsStore(join(app.getPath('userData'), 'settings.json'));
const perf = earlySettings.get().performance;
if (perf.uncappedFps) {
  // Lets high-frame-rate content (and high-refresh displays) present frames as fast as they are decoded.
  app.commandLine.appendSwitch('disable-frame-rate-limit');
  app.commandLine.appendSwitch('disable-gpu-vsync');
}
if (!perf.hardwareDecode) app.commandLine.appendSwitch('disable-accelerated-video-decode');
const features = ['PlatformHEVCDecoderSupport'];
if (process.platform === 'linux' && perf.hardwareDecode) features.push('VaapiVideoDecoder', 'VaapiIgnoreDriverChecks', 'AcceleratedVideoDecodeLinuxGL');
const disabled: string[] = [];
if (process.platform === 'win32') disabled.push('CalculateNativeWinOcclusion'); // keep rendering/audio alive when covered
app.commandLine.appendSwitch('enable-features', features.join(','));
if (disabled.length) app.commandLine.appendSwitch('disable-features', disabled.join(','));
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
if (testMode) {
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
}

let services: ReturnType<typeof createServices> | null = null;
const pendingOpen: string[] = [];
const startupTimers: NodeJS.Timeout[] = [];

function createServices() {
  const paths = appPaths();
  initLog(paths.logs);
  const settings = earlySettings;
  const db = new Db(paths.db);
  const repo = new LibraryRepo(db);
  const ffmpeg = new Ffmpeg(settings);
  const indexer = new Indexer(repo, settings, ffmpeg, paths);
  const watcher = new LibraryWatcher(indexer);
  const zips = new ZipCache();
  const playback = new PlaybackService(repo, ffmpeg, settings);
  const art = new ArtService(repo, ffmpeg, paths, settings);
  const meta = new MetadataService(db, repo, paths, settings);
  const organise = new OrganiseService(db, repo, indexer, paths, undefined, (p) => shell.trashItem(p));
  const rename = new BulkRenameService(db, repo, indexer, paths);
  const sprites = new SpriteService(repo, ffmpeg, paths, settings);
  const insights = new InsightsRepo(db);
  const subtitles = new SubtitleService(db, repo, settings, paths);
  const lrclib = new LrclibService(db, repo, settings);
  const pdfs = new PdfReader();
  const comics = new ComicReader(zips, pdfs);
  const wm = new WindowManager(settings, { preload: join(__dirname, '../preload/index.cjs'), devUrl, testMode });
  // ----- 07 casting -----
  const cast = new CastService({
    getRow: (id) => repo.getRow(id), playback, settings,
    emit: (status) => { const w = wm.win; if (w && !w.isDestroyed()) w.webContents.send('gravity:event:cast:status', status); }
  });
  // ----- discord presence -----
  const covers = new PresenceArtwork(db, () => settings.get());
  const presence = new PresenceService({
    settings: () => settings.get(), getRow: (id) => repo.getRow(id), artwork: (subject) => covers.resolve(subject), client: () => new DiscordIpc(),
    emit: (status) => { const w = wm.win; if (w && !w.isDestroyed()) w.webContents.send('gravity:event:presence:status', status); }
  });
  return { paths, settings, db, repo, playlists: new PlaylistRepo(db), stats: new StatsRepo(db), indexer, watcher, ffmpeg, playback, art, meta, organise, rename, sprites, insights, lrclib, subtitles, cast, presence, comics, zips, wm, devUrl, testMode };
}

function mediaPathsFrom(argv: string[]): string[] {
  return argv.slice(1).filter((a) => !a.startsWith('-') && kindOfExt(extOf(a)) != null);
}

async function openFiles(paths: string[]): Promise<void> {
  if (!services || paths.length === 0) return;
  const ids = await services.indexer.ingestFiles(paths);
  services.indexer.flushChanges();
  services.wm.focus();
  services.wm.win?.webContents.send('gravity:event:open-media', ids);
}

app.on('second-instance', (_e, argv) => {
  services?.wm.focus();
  void openFiles(mediaPathsFrom(argv));
});
app.on('open-file', (e, path) => {
  e.preventDefault();
  if (services) void openFiles([path]);
  else pendingOpen.push(path);
});

app.whenReady().then(async () => {
  services = createServices();
  const s = services;
  const rendererDir = devUrl ? null : join(app.getAppPath(), 'dist/renderer');
  installProtocol({ repo: s.repo, playback: s.playback, art: s.art, sprites: s.sprites, comics: s.comics, zips: s.zips, rendererDir });

  // The app never needs sensor/camera access; only full screen is granted.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'fullscreen'));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'fullscreen' || permission === 'media');

  registerIpc(s);

  // ----- metadata auto-match -----
  let matchTimer: NodeJS.Timeout | null = null;
  const matchSoon = (delay: number) => {
    if (matchTimer) clearTimeout(matchTimer);
    matchTimer = setTimeout(() => {
      matchTimer = null;
      if (!s.db.isOpen) return;
      s.meta.autoMatchNew().then(
        (r) => { if (r && r.matched + r.episodes > 0) s.indexer.emit('changed', { added: 0, updated: r.matched + r.episodes, removed: 0, kinds: ['video'] }); },
        (err: unknown) => log.warn('Auto-match failed', (err as Error).message)
      );
    }, delay);
    startupTimers.push(matchTimer);
  };
  s.indexer.on('changed', (c) => {
    if (c.added === 0) return;
    matchSoon(5000);
    s.art.prewarm(s.db.all<{ id: number }>("SELECT id FROM media WHERE kind = 'video' AND art_src = 'frame' AND missing = 0 ORDER BY added_at DESC LIMIT 500").map((r) => r.id).reverse());
  });
  s.settings.on('changed', (next, prev) => {
    if (changedIn(next, prev, (x) => [x.metadata.enabled, x.metadata.autoMatch, x.metadata.tmdb, x.metadata.tmdbKey, x.metadata.anilist])) matchSoon(2000);
  });
  const win = s.wm.create();
  const rebuild = () => buildMenu(s.settings, s.wm, !!devUrl || testMode || process.env.GRAVITY_DEBUG === '1', s.paths.logs);
  rebuild();
  let menuTimer: NodeJS.Timeout | null = null;
  // The menu only shows keyboard shortcuts, so only a hotkey change needs a rebuild.
  s.settings.on('changed', (next, prev) => { if (!changedIn(next, prev, (x) => x.hotkeys)) return; if (menuTimer) clearTimeout(menuTimer); menuTimer = setTimeout(rebuild, 300); });

  win.webContents.once('did-finish-load', () => {
    // Startup work happens after the window is up, so the UI is never waiting on the disk.
    // Library work waits for the first screen to settle; the artwork prune is housekeeping and comes last.
    let recovered: Promise<void> = Promise.resolve();
    startupTimers.push(setTimeout(() => {
      void s.ffmpeg.resolve();
      // An interrupted rename is put back before anything else takes the scan lock, watches or scans.
      recovered = s.rename.recover().then(
        (messages) => { for (const message of messages) if (!win.isDestroyed()) win.webContents.send('gravity:event:toast', { kind: 'info', message }); },
        (err: unknown) => log.error('Rename recovery failed', err)
      );
      void openFiles([...pendingOpen.splice(0), ...mediaPathsFrom(process.argv)]);
    }, 600));
    startupTimers.push(setTimeout(async () => {
      await recovered;
      void s.watcher.sync(s.repo.listRoots(), s.settings.get().library.watch);
      if (s.settings.get().library.scanOnStartup && !testMode) void s.indexer.scanAll();
      // The first stream would otherwise run these probes while the user waits. warm() waits for ffmpeg detection itself.
      void s.playback.warm();
    }, 3000));
    matchSoon(20_000);
    startupTimers.push(setTimeout(() => void s.art.prune(), 60_000));
  });

  powerMonitor.on('resume', () => {
    // Drives may have been unmounted/remounted while asleep.
    win.webContents.send('gravity:event:system:resume', null);
    if (s.settings.get().library.scanOnStartup) setTimeout(() => void s.indexer.scanAll(), 3000);
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) s.wm.create();
  });
});

app.on('window-all-closed', () => app.quit());

app.on('before-quit', () => {
  if (!services) return;
  const s = services;
  for (const t of startupTimers) clearTimeout(t);
  s.settings.flush();
  void s.cast.closeAll();
  s.presence.close();
  s.playback.closeAll();
  s.zips.clear();
  void s.watcher.stopAll();
  try { s.db.close(); } catch (err) { log.warn('DB close failed', err); }
});

process.on('uncaughtException', (err) => log.error('Uncaught exception', err));
process.on('unhandledRejection', (err) => log.error('Unhandled rejection', err));
