import { Gamepad2 } from 'lucide-react';
import { appIdOf, validAppId } from '@shared/presence';
import { IconButton } from './ui';
import { usePresenceStatus } from '../state/presence';
import { useSettings } from '../state/settings';
import { useUi } from '../state/ui';
import { useVideoPlayer } from '../lib/video-engine';
import { navigate } from '../state/router';

/** The players' Discord switch: highlighted while what you play is shared to your profile. */
export function PresenceButton({ className = '', size = 16 }: { className?: string; size?: number }) {
  const p = useSettings((s) => s.settings.presence);
  const update = useSettings((s) => s.update);
  const status = usePresenceStatus();
  if (!p.playerButton) return null;

  const ready = validAppId(appIdOf(p));
  const on = p.enabled && ready;
  const label = !ready ? 'Set up Discord status'
    : !p.enabled ? 'Show on Discord'
    : status.state === 'unavailable' || status.state === 'error' ? `Discord status on, not connected: ${status.message}`
    : 'Showing on Discord (click to stop)';

  const click = () => {
    const ui = useUi.getState();
    if (!ready) {
      const open = () => { useVideoPlayer.getState().close(); navigate({ name: 'settings', pane: 'discord' }); };
      ui.toast('info', 'Discord needs an application ID first.', { label: 'Open Settings', run: open });
      return;
    }
    update({ presence: { enabled: !p.enabled } });
    ui.toast('info', p.enabled ? 'Stopped showing on Discord' : 'Showing on Discord');
  };
  return <IconButton icon={Gamepad2} label={label} active={on} onClick={click} className={className} size={size} />;
}
