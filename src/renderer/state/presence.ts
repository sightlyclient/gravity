import { create } from 'zustand';
import type { PresenceStatus } from '@shared/presence';
import { invoke, on, quiet } from '../api';

const store = create<PresenceStatus>(() => ({ state: 'off', user: null, message: null, sharing: null }));
let listening = false;

/** The connection to Discord, as the main process last reported it. */
export function usePresenceStatus(): PresenceStatus {
  if (!listening) {
    listening = true;
    on('presence:status', (s) => store.setState(s, true));
    quiet(invoke('presence:status').then((s) => store.setState(s, true)));
  }
  return store();
}
