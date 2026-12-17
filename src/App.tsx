import { useEffect, useState } from 'react';
import {
  DEFAULT_CONFIG,
  DEFAULT_LIBRARY,
  DEFAULT_PHONE_STATUS,
  DEFAULT_PLAYER,
  DEFAULT_TRANSFERS,
  nomaApi,
} from './api/tauri';
import type {
  AppConfig,
  DetailTarget,
  LibrarySnapshot,
  LibrarySubTab,
  MainTab,
  PhoneConnectionStatus,
  PlayerStateSnapshot,
  SourceFilter,
  ThemeMode,
  TransferSnapshot,
} from './types';
import { Sidebar } from './components/Sidebar';
import { PlayerDock } from './components/PlayerDock';
import { Titlebar } from './components/Titlebar';
import { HomeView } from './views/HomeView';
import { LibraryView } from './views/LibraryView';
import { DetailView } from './views/DetailView';
import { QueueView } from './views/QueueView';
import { NowPlayingView } from './views/NowPlayingView';
import { SettingsView } from './views/SettingsView';
import { PhoneConnectView } from './views/PhoneConnectView';
import { TransferView } from './views/TransferView';
import { MetadataUtilityView } from './views/MetadataUtilityView';

export function App() {
  const [config, setConfig] = useState<AppConfig>(DEFAULT_CONFIG);
  const [library, setLibrary] = useState<LibrarySnapshot>(DEFAULT_LIBRARY);
  const [player, setPlayer] = useState<PlayerStateSnapshot>(DEFAULT_PLAYER);
  const [phoneStatus, setPhoneStatus] = useState<PhoneConnectionStatus>(DEFAULT_PHONE_STATUS);
  const [transfers, setTransfers] = useState<TransferSnapshot>(DEFAULT_TRANSFERS);

  const [activeTab, setActiveTab] = useState<MainTab>('home');
  const [librarySubTab, setLibrarySubTab] = useState<LibrarySubTab>('albums');
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [detailTarget, setDetailTarget] = useState<DetailTarget | null>(null);
  const [nowPlayingOpen, setNowPlayingOpen] = useState(false);
  const [nowPlayingDrawer, setNowPlayingDrawer] = useState<'none' | 'queue' | 'lyrics'>('none');

  // Apply active theme to root HTML element
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', config.theme);
  }, [config.theme]);

  // Bootstrap state & subscribe to Tauri Rust backend events
  useEffect(() => {
    let mounted = true;
    const unlisteners: Array<() => void> = [];

    (async () => {
      const [cfg, lib, pl, ph, xfer] = await Promise.all([
        nomaApi.getAppConfig(),
        nomaApi.getLibrary(),
        nomaApi.getPlayerState(),
        nomaApi.getPhoneStatus(),
        nomaApi.getTransfers(),
      ]);
      if (!mounted) return;
      setConfig(cfg);
      setLibrary(lib);
      setPlayer(pl);
      setPhoneStatus(ph);
      setTransfers(xfer);

      const unlistenPlayer = await nomaApi.listenPlayerState((next) => {
        if (mounted) setPlayer(next);
      });
      const unlistenLib = await nomaApi.listenLibraryUpdated((next) => {
        if (mounted) setLibrary(next);
      });
      const unlistenPhone = await nomaApi.listenPhoneStatus((next) => {
        if (mounted) setPhoneStatus(next);
      });
      const unlistenTransfers = await nomaApi.listenTransfersUpdated((next) => {
        if (mounted) setTransfers(next);
      });
      unlisteners.push(unlistenPlayer, unlistenLib, unlistenPhone, unlistenTransfers);
    })();

    return () => {
      mounted = false;
      unlisteners.forEach((fn) => fn());
    };
  }, []);

  // Desktop keyboard shortcuts (Space = Play/Pause, Arrows = Seek, Esc = Close Now Playing)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      if (e.code === 'Space') {
        e.preventDefault();
        nomaApi.togglePlayPause().then(setPlayer);
      } else if (e.code === 'Escape' && nowPlayingOpen) {
        setNowPlayingOpen(false);
      } else if (e.code === 'ArrowRight' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        nomaApi.nextTrack().then(setPlayer);
      } else if (e.code === 'ArrowLeft' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        nomaApi.prevTrack().then(setPlayer);
      } else if (e.code === 'ArrowRight' && player.currentTrack) {
        e.preventDefault();
        const nextPos = Math.min(player.durationMs, player.positionMs + 5000);
        nomaApi.seekTo(nextPos).then(setPlayer);
      } else if (e.code === 'ArrowLeft' && player.currentTrack) {
        e.preventDefault();
        const nextPos = Math.max(0, player.positionMs - 5000);
        nomaApi.seekTo(nextPos).then(setPlayer);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [nowPlayingOpen, player.currentTrack, player.durationMs, player.positionMs]);

  const handleSelectTab = (tab: MainTab) => {
    setActiveTab(tab);
    setDetailTarget(null);
  };

  const handleAddMusicDir = async () => {
    const folder = await nomaApi.pickMusicDirectory();
    if (folder) {
      const updated = await nomaApi.addMusicDir(folder);
      setLibrary(updated);
    }
  };

  const handleSelectTheme = async (theme: ThemeMode) => {
    setConfig((prev) => ({ ...prev, theme }));
    const updated = await nomaApi.setTheme(theme);
    setConfig(updated);
  };

  const isCurrentFavorite = Boolean(
    player.currentTrack && library.favoriteIds.includes(player.currentTrack.id),
  );

  // Only pass editable local playlists into TrackRow's "Add to Playlist" picker
  const editablePlaylists = library.playlists.filter((p) => p.source === 'local');

  return (
    <div className="flex flex-col h-screen w-screen overflow-hidden bg-[var(--bg)] text-[var(--on-surface)]">
      <Titlebar currentTrack={player.currentTrack} isPlaying={player.isPlaying} />

      <div className="flex flex-1 min-h-0 w-full overflow-hidden">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        trackCount={library.tracks.length}
        queueCount={player.queue.length}
        phoneConnected={phoneStatus.connected}
        isScanning={library.isScanning}
      />

      <main className="flex-1 min-w-0 h-full overflow-y-auto">
        {detailTarget ? (
          <DetailView
            target={detailTarget}
            library={{ ...library, playlists: library.playlists }}
            player={player}
            onBack={() => setDetailTarget(null)}
            onOpenDetail={setDetailTarget}
            onPlayQueue={(ids, idx, shuffle) =>
              nomaApi.playQueue(ids, idx, shuffle).then(setPlayer)
            }
            onToggleFavorite={(id) => nomaApi.toggleFavorite(id).then(setLibrary)}
            onPlayNext={(id) => nomaApi.enqueueNext(id).then(setPlayer)}
            onAddToQueue={(id) => nomaApi.enqueueEnd(id).then(setPlayer)}
            onAddToPlaylist={(plId, id) =>
              nomaApi.addTrackToPlaylist(plId, id).then(setLibrary)
            }
            onRemoveFromPlaylist={(plId, id) =>
              nomaApi.removeTrackFromPlaylist(plId, id).then(setLibrary)
            }
            onRenamePlaylist={(plId, name) =>
              nomaApi.renamePlaylist(plId, name).then(setLibrary)
            }
            onDeletePlaylist={(plId) => nomaApi.deletePlaylist(plId).then(setLibrary)}
          />
        ) : activeTab === 'home' ? (
          <HomeView
            userName={config.userName}
            library={library}
            player={player}
            onPlayTrack={(id) => nomaApi.playTrack(id).then(setPlayer)}
            onPlayQueue={(ids, idx, shuffle) =>
              nomaApi.playQueue(ids, idx, shuffle).then(setPlayer)
            }
            onTogglePlay={() => nomaApi.togglePlayPause().then(setPlayer)}
            onSeek={(ms) => nomaApi.seekTo(ms).then(setPlayer)}
            onOpenNowPlaying={() => setNowPlayingOpen(true)}
            onOpenDetail={setDetailTarget}
            onAddMusicFolder={handleAddMusicDir}
            onOpenPhoneConnect={() => handleSelectTab('phone')}
            onRescan={() => nomaApi.rescanLibrary().then(setLibrary)}
          />
        ) : activeTab === 'library' ? (
          <LibraryView
            library={library}
            editablePlaylists={editablePlaylists}
            player={player}
            subTab={librarySubTab}
            onChangeSubTab={setLibrarySubTab}
            sourceFilter={sourceFilter}
            onChangeSourceFilter={setSourceFilter}
            onOpenDetail={setDetailTarget}
            onPlayQueue={(ids, idx, shuffle) =>
              nomaApi.playQueue(ids, idx, shuffle).then(setPlayer)
            }
            onToggleFavorite={(id) => nomaApi.toggleFavorite(id).then(setLibrary)}
            onPlayNext={(id) => nomaApi.enqueueNext(id).then(setPlayer)}
            onAddToQueue={(id) => nomaApi.enqueueEnd(id).then(setPlayer)}
            onAddToPlaylist={(plId, id) =>
              nomaApi.addTrackToPlaylist(plId, id).then(setLibrary)
            }
            onCreatePlaylist={(name) => nomaApi.createPlaylist(name).then(setLibrary)}
          />
        ) : activeTab === 'queue' ? (
          <QueueView
            player={player}
            onJumpToIndex={(idx) => nomaApi.jumpToQueueIndex(idx).then(setPlayer)}
            onRemoveAt={(idx) => nomaApi.removeFromQueue(idx).then(setPlayer)}
            onReorder={(from, to) => nomaApi.reorderQueue(from, to).then(setPlayer)}
            onClearQueue={() => nomaApi.clearQueue().then(setPlayer)}
            onSaveAsPlaylist={(name, ids) =>
              nomaApi.createPlaylist(name, ids).then(setLibrary)
            }
          />
        ) : activeTab === 'phone' ? (
          <PhoneConnectView
            status={phoneStatus}
            onScan={() => nomaApi.discoverPhones()}
            onPair={async (baseUrl, pin) => {
              const st = await nomaApi.pairPhone(
                baseUrl,
                pin,
                config.userName ? `${config.userName}'s PC` : undefined,
              );
              setPhoneStatus(st);
              const lib = await nomaApi.getLibrary();
              setLibrary(lib);
            }}
            onSync={async () => {
              const st = await nomaApi.syncPhoneLibrary();
              setPhoneStatus(st);
              const lib = await nomaApi.getLibrary();
              setLibrary(lib);
            }}
            onDisconnect={async () => {
              const st = await nomaApi.disconnectPhone();
              setPhoneStatus(st);
              const lib = await nomaApi.getLibrary();
              setLibrary(lib);
            }}
            onBrowsePhoneLibrary={() => {
              setSourceFilter('phone');
              handleSelectTab('library');
            }}
          />
        ) : activeTab === 'transfer' ? (
          <TransferView
            library={library}
            phoneStatus={phoneStatus}
            transfers={transfers}
            onTransfersChange={setTransfers}
            onOpenPhoneConnect={() => handleSelectTab('phone')}
          />
        ) : activeTab === 'metadata' ? (
          <MetadataUtilityView
            library={library}
            onLibraryUpdated={setLibrary}
          />
        ) : (
          <SettingsView
            theme={config.theme}
            userName={config.userName}
            minimizeToTray={config.minimizeToTray ?? true}
            library={library}
            player={player}
            onSelectTheme={handleSelectTheme}
            onSaveUserName={(name) => nomaApi.setUserName(name).then(setConfig)}
            onToggleMinimizeToTray={(enabled) => {
              setConfig((prev) => ({ ...prev, minimizeToTray: enabled }));
              nomaApi.setMinimizeToTray(enabled).then(setConfig);
            }}
            onAddDirectory={handleAddMusicDir}
            onRemoveDirectory={(path) => nomaApi.removeMusicDir(path).then(setLibrary)}
            onRescan={() => nomaApi.rescanLibrary().then(setLibrary)}
            onSelectOutput={(dev) => nomaApi.setOutputDevice(dev).then(setPlayer)}
          />
        )}
      </main>
      </div>

      {/* Bottom Floating Full-Pill Monochrome Player Dock */}
      {!nowPlayingOpen && (
        <PlayerDock
          player={player}
          onTogglePlay={() => nomaApi.togglePlayPause().then(setPlayer)}
          onNext={() => nomaApi.nextTrack().then(setPlayer)}
          onPrev={() => nomaApi.prevTrack().then(setPlayer)}
          onSeek={(ms) => nomaApi.seekTo(ms).then(setPlayer)}
          onToggleShuffle={() => nomaApi.toggleShuffle().then(setPlayer)}
          onCycleRepeat={() => nomaApi.cycleRepeatMode().then(setPlayer)}
          onVolumeChange={(v) => nomaApi.setVolume(v).then(setPlayer)}
          onSelectOutput={(dev) => nomaApi.setOutputDevice(dev).then(setPlayer)}
          onOpenQueue={() => handleSelectTab('queue')}
          onOpenLyrics={() => {
            setNowPlayingDrawer('lyrics');
            setNowPlayingOpen(true);
          }}
          onOpenNowPlaying={() => {
            setNowPlayingDrawer('none');
            setNowPlayingOpen(true);
          }}
        />
      )}

      {/* Full-Window Immersive Now Playing Overlay */}
      {nowPlayingOpen && (
        <NowPlayingView
          player={player}
          isFavorite={isCurrentFavorite}
          initialDrawer={nowPlayingDrawer}
          onClose={() => setNowPlayingOpen(false)}
          onTogglePlay={() => nomaApi.togglePlayPause().then(setPlayer)}
          onNext={() => nomaApi.nextTrack().then(setPlayer)}
          onPrev={() => nomaApi.prevTrack().then(setPlayer)}
          onSeek={(ms) => nomaApi.seekTo(ms).then(setPlayer)}
          onToggleShuffle={() => nomaApi.toggleShuffle().then(setPlayer)}
          onCycleRepeat={() => nomaApi.cycleRepeatMode().then(setPlayer)}
          onToggleFavorite={() => {
            if (player.currentTrack) {
              nomaApi.toggleFavorite(player.currentTrack.id).then(setLibrary);
            }
          }}
          onVolumeChange={(v) => nomaApi.setVolume(v).then(setPlayer)}
          onJumpToQueueIndex={(idx) => nomaApi.jumpToQueueIndex(idx).then(setPlayer)}
        />
      )}
    </div>
  );
}
export default App;
