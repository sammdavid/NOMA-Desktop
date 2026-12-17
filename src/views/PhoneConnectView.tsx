import { useEffect, useState } from 'react';
import {
  Cable,
  Cpu,
  Library,
  Link2Off,
  RefreshCw,
  Search,
  Smartphone,
  Wifi,
} from 'lucide-react';
import {
  formatBytes,
  type DiscoveredPhone,
  type PhoneConnectionStatus,
} from '../types';

interface PhoneConnectViewProps {
  status: PhoneConnectionStatus;
  onScan: () => Promise<DiscoveredPhone[]>;
  onPair: (baseUrl: string, pin: string) => Promise<void>;
  onSync: () => Promise<void>;
  onDisconnect: () => Promise<void>;
  onBrowsePhoneLibrary: () => void;
}

export function PhoneConnectView({
  status,
  onScan,
  onPair,
  onSync,
  onDisconnect,
  onBrowsePhoneLibrary,
}: PhoneConnectViewProps) {
  const [discovered, setDiscovered] = useState<DiscoveredPhone[]>([]);
  const [scanning, setScanning] = useState(false);
  const [selectedUrl, setSelectedUrl] = useState<string | null>(null);
  const [pinInput, setPinInput] = useState('');
  const [manualAddress, setManualAddress] = useState('');
  const [manualPin, setManualPin] = useState('');
  const [busyAction, setBusyAction] = useState(false);
  const [uiError, setUiError] = useState<string | null>(null);

  const runScan = async () => {
    setScanning(true);
    setUiError(null);
    try {
      const list = await onScan();
      setDiscovered(list);
      if (list.length > 0 && !selectedUrl) {
        setSelectedUrl(list[0].baseUrl);
      }
    } catch (e) {
      setUiError(String(e));
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    if (!status.connected) {
      void runScan();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handlePairDiscovered = async (e: React.FormEvent, baseUrl: string) => {
    e.preventDefault();
    if (pinInput.replace(/\D/g, '').length !== 6) {
      setUiError('Enter the 6-digit PIN shown on your phone in Profile → PC Connect.');
      return;
    }
    setBusyAction(true);
    setUiError(null);
    try {
      await onPair(baseUrl, pinInput);
      setPinInput('');
    } catch (err) {
      setUiError(String(err));
    } finally {
      setBusyAction(false);
    }
  };

  const handleManualPair = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualAddress.trim()) {
      setUiError('Enter your phone address (e.g. 192.168.1.25:8765 or 127.0.0.1:8765).');
      return;
    }
    if (manualPin.replace(/\D/g, '').length !== 6) {
      setUiError('Enter the 6-digit PIN from Noma Android.');
      return;
    }
    setBusyAction(true);
    setUiError(null);
    try {
      await onPair(manualAddress.trim(), manualPin);
      setManualPin('');
    } catch (err) {
      setUiError(String(err));
    } finally {
      setBusyAction(false);
    }
  };

  const handleSync = async () => {
    setBusyAction(true);
    setUiError(null);
    try {
      await onSync();
    } catch (err) {
      setUiError(String(err));
    } finally {
      setBusyAction(false);
    }
  };

  return (
    <div className="px-8 pt-8 pb-32 max-w-[920px] mx-auto space-y-8">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-[12px] font-semibold uppercase tracking-[0.12em] text-[var(--on-surface-variant)]">
            Companion Streaming
          </p>
          <h1 className="text-[30px] font-bold tracking-[-0.025em] text-[var(--on-surface)] mt-1">
            Phone Connect
          </h1>
        </div>

        <button
          type="button"
          onClick={runScan}
          disabled={scanning}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-[var(--surface-container)] hover:bg-[var(--surface-high)] text-[13px] font-semibold text-[var(--on-surface)] transition-colors disabled:opacity-50"
        >
          <Search className={`w-3.5 h-3.5 ${scanning ? 'animate-pulse' : ''}`} />
          <span>{scanning ? 'Scanning LAN & USB...' : 'Scan Network & USB'}</span>
        </button>
      </div>

      {/* Error Banner */}
      {(uiError || status.lastError) && (
        <div className="noma-card p-4 border-l-2 border-l-[var(--destructive)] text-[13px] text-[var(--destructive)]">
          {uiError || status.lastError}
        </div>
      )}

      {/* Active / Paired Phone Card */}
      {status.paired && (
        <section className="noma-card p-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-center gap-4">
              <div
                className={`w-12 h-12 rounded-full flex items-center justify-center shrink-0 ${
                  status.connected
                    ? 'bg-[var(--on-surface)] text-[var(--on-primary)]'
                    : 'bg-[var(--surface-container)] text-[var(--on-surface-variant)]'
                }`}
              >
                <Smartphone className="w-5 h-5" />
              </div>

              <div>
                <div className="flex items-center gap-2.5">
                  <h2 className="text-[19px] font-bold text-[var(--on-surface)]">
                    {status.deviceName || 'Paired Phone'}
                  </h2>
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--surface-container)] text-[var(--on-surface)]">
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        status.connected ? 'bg-emerald-500' : 'bg-[var(--outline)]'
                      }`}
                    />
                    <span>{status.connected ? 'Connected' : 'Offline'}</span>
                  </span>
                  {status.connectionKind && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--surface-container)] text-[var(--on-surface-variant)]">
                      {status.connectionKind === 'usb' ? (
                        <Cable className="w-3 h-3" />
                      ) : (
                        <Wifi className="w-3 h-3" />
                      )}
                      <span>
                        {status.connectionKind === 'usb' ? 'USB Tunnel' : 'Wi-Fi LAN'}
                      </span>
                    </span>
                  )}
                </div>

                <p className="text-[12.5px] text-[var(--on-surface-variant)] mt-1">
                  {status.baseUrl} · {status.trackCount} tracks · {status.playlistCount} playlists
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {status.connected && (
                <button
                  type="button"
                  onClick={onBrowsePhoneLibrary}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-[var(--on-surface)] text-[var(--on-primary)] text-[13px] font-semibold hover:opacity-90 transition-opacity"
                >
                  <Library className="w-3.5 h-3.5" />
                  <span>Browse Phone Library</span>
                </button>
              )}

              <button
                type="button"
                onClick={handleSync}
                disabled={busyAction}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[var(--surface-container)] hover:bg-[var(--surface-high)] text-[13px] font-semibold text-[var(--on-surface)] transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${busyAction ? 'animate-spin' : ''}`} />
                <span>{status.connected ? 'Sync' : 'Reconnect'}</span>
              </button>

              <button
                type="button"
                onClick={() => void onDisconnect()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-[var(--surface-container)] hover:bg-[var(--surface-high)] text-[13px] font-semibold text-[var(--destructive)] transition-colors"
              >
                <Link2Off className="w-3.5 h-3.5" />
                <span>Disconnect</span>
              </button>
            </div>
          </div>

          {/* Zero-Buffer RAM Cache Telemetry Strip */}
          <div className="rounded-xl bg-[var(--surface-container)] px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-[12.5px]">
            <div className="flex items-center gap-2.5 text-[var(--on-surface)] font-medium">
              <Cpu className="w-4 h-4 text-[var(--on-surface-variant)]" />
              <span>Zero-Buffer RAM Read-Ahead Engine</span>
            </div>
            <div className="text-[var(--on-surface-variant)]">
              {status.ramCachedTracks} {status.ramCachedTracks === 1 ? 'track' : 'tracks'} in RAM (
              {formatBytes(status.ramCachedBytes)}) · 0 bytes written to disk
            </div>
          </div>
        </section>
      )}

      {/* Discovered Phones on LAN / USB */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-[15px] font-bold text-[var(--on-surface)]">
            Available Devices
          </h2>
          <span className="text-[12px] text-[var(--on-surface-variant)]">
            Turn on Profile → PC Connect in Noma Android
          </span>
        </div>

        {discovered.length === 0 ? (
          <div className="noma-card p-7 text-center space-y-2">
            <p className="text-[14px] font-semibold text-[var(--on-surface)]">
              {scanning ? 'Searching your local Wi-Fi and USB...' : 'No companion phones detected yet'}
            </p>
            <p className="text-[12.5px] text-[var(--on-surface-variant)] max-w-lg mx-auto">
              Open Noma on your Android phone, go to Profile → PC Connect, toggle Companion Server
              ON, then click Scan Network &amp; USB above (or connect below by address).
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {discovered.map((dev) => {
              const expanded = selectedUrl === dev.baseUrl;
              const alreadyConnected =
                status.connected && status.baseUrl === dev.baseUrl;

              return (
                <div key={dev.baseUrl} className="noma-card p-5 space-y-4">
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="w-10 h-10 rounded-full bg-[var(--surface-container)] flex items-center justify-center text-[var(--on-surface)] shrink-0">
                        {dev.connectionKind === 'usb' ? (
                          <Cable className="w-4 h-4" />
                        ) : (
                          <Wifi className="w-4 h-4" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-[14.5px] font-bold text-[var(--on-surface)] truncate">
                            {dev.deviceName}
                          </span>
                          <span className="px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-[var(--surface-container)] text-[var(--on-surface-variant)]">
                            {dev.connectionKind === 'usb'
                              ? 'USB · Zero Wi-Fi'
                              : 'Wi-Fi LAN'}
                          </span>
                        </div>
                        <div className="text-[12px] text-[var(--on-surface-variant)] truncate">
                          {dev.baseUrl} · Noma v{dev.nomaVersion}
                        </div>
                      </div>
                    </div>

                    {alreadyConnected ? (
                      <span className="px-3.5 py-1.5 rounded-full bg-[var(--surface-container)] text-[12px] font-semibold text-[var(--on-surface)]">
                        Active
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setSelectedUrl(expanded ? null : dev.baseUrl)}
                        className="px-4 py-2 rounded-full bg-[var(--on-surface)] text-[var(--on-primary)] text-[12.5px] font-semibold hover:opacity-90 transition-opacity"
                      >
                        {expanded ? 'Cancel' : 'Pair'}
                      </button>
                    )}
                  </div>

                  {expanded && !alreadyConnected && (
                    <form
                      onSubmit={(e) => void handlePairDiscovered(e, dev.baseUrl)}
                      className="pt-3 border-t border-[var(--divider)] flex flex-wrap items-center gap-3"
                    >
                      <input
                        type="text"
                        inputMode="numeric"
                        autoFocus
                        maxLength={7}
                        value={pinInput}
                        onChange={(e) => setPinInput(e.target.value)}
                        placeholder="6-digit PIN (e.g. 590 899)"
                        className="flex-1 min-w-[200px] px-4 py-2 rounded-full bg-[var(--surface-container)] text-[14px] font-semibold tracking-wider text-[var(--on-surface)] placeholder:font-normal placeholder:tracking-normal placeholder:text-[var(--on-surface-variant)] focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={busyAction}
                        className="px-5 py-2 rounded-full bg-[var(--on-surface)] text-[var(--on-primary)] text-[13px] font-semibold hover:opacity-90 disabled:opacity-50"
                      >
                        {busyAction ? 'Pairing...' : 'Connect Phone'}
                      </button>
                    </form>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Manual Address Connection */}
      <section className="space-y-3">
        <h2 className="text-[15px] font-bold text-[var(--on-surface)]">
          Manual Address
        </h2>
        <form
          onSubmit={(e) => void handleManualPair(e)}
          className="noma-card p-5 flex flex-wrap items-center gap-3"
        >
          <input
            type="text"
            value={manualAddress}
            onChange={(e) => setManualAddress(e.target.value)}
            placeholder="http://192.168.1.x:8765 or 127.0.0.1:8765"
            className="flex-1 min-w-[230px] px-4 py-2 rounded-full bg-[var(--surface-container)] text-[13.5px] text-[var(--on-surface)] placeholder:text-[var(--on-surface-variant)] focus:outline-none"
          />
          <input
            type="text"
            inputMode="numeric"
            maxLength={7}
            value={manualPin}
            onChange={(e) => setManualPin(e.target.value)}
            placeholder="6-digit PIN"
            className="w-40 px-4 py-2 rounded-full bg-[var(--surface-container)] text-[13.5px] font-semibold tracking-wider text-[var(--on-surface)] placeholder:font-normal placeholder:tracking-normal placeholder:text-[var(--on-surface-variant)] focus:outline-none"
          />
          <button
            type="submit"
            disabled={busyAction}
            className="px-5 py-2 rounded-full bg-[var(--on-surface)] text-[var(--on-primary)] text-[13px] font-semibold hover:opacity-90 disabled:opacity-50"
          >
            {busyAction ? 'Pairing...' : 'Pair'}
          </button>
        </form>
      </section>
    </div>
  );
}
