import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { DEFAULT_FIRST_GRACE_MS } from '../../services/scoring';

const themeNames = ['dark', 'light'];

export enum TwitchMode {
  Disabled = 0,
  Channel = 1,
}

type SettingsData = {
  addEveryUser: boolean;
  chatNotifications: boolean;
  previewGuessNumber: boolean;
  acceptanceDelay: number;
  questionTimeLimit: number;
  scoreCommandMode: TwitchMode;
  gracePeriodMs: number;
}

type ExtraSettingsData = {
  theme: number;
}

type Actions = {
  isInitialized: () => boolean;
  reset: () => void;
  update: (data: SettingsData) => void;
  toggleTheme: () => void;
}

const initialState: SettingsData & ExtraSettingsData = {
  addEveryUser: true,
  chatNotifications: true,
  previewGuessNumber: false,
  acceptanceDelay: 10,
  questionTimeLimit: 30,
  scoreCommandMode: TwitchMode.Channel,
  gracePeriodMs: DEFAULT_FIRST_GRACE_MS,
  theme: 0,
};

const setTheme = (theme: number) => {
  document.documentElement.setAttribute('data-bs-theme', themeNames[theme]);
};

export const useSettingsStore = create<SettingsData & ExtraSettingsData & Actions>()(
  persist(
    (set, get) => ({
      ...initialState,
      isInitialized: () => { return true; },
      reset: () => set(initialState),
      update: (data: SettingsData) => set(data),
      toggleTheme: () => {
        set((state) => {
          const newTheme = 1 - state.theme;
          setTheme(newTheme);
          return ({ theme: newTheme });
        });
      },
    }),
    {
      name: 'settings_storage',
      // v1 : mode « chuchotement » (2) retiré avec le scope whispers:edit → bascule sur le tchat
      // v2 : délai d'acceptation borné à 1–10 s (ancien slider 0–20)
      // v3 : délai d'acceptation borné à 5–20 s
      version: 3,
      migrate: (persisted: any) => {
        if (persisted?.scoreCommandMode === 2) persisted.scoreCommandMode = TwitchMode.Channel;
        if (typeof persisted?.acceptanceDelay === 'number') {
          persisted.acceptanceDelay = Math.min(20, Math.max(5, persisted.acceptanceDelay));
        }
        return persisted;
      },
      onRehydrateStorage: () => {
        return (state, error) => {
          if (!error && state) {
            setTheme(state.theme);
          }
        };
      },
    },
  ),
);
