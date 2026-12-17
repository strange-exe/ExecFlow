// App preferences kept on this device (localStorage "codeeditor:settings"). Every value is checked
// on read, so an edited or old entry can't put the app in a bad state.
import type { BuildOptions } from "../core/types";

export const C_STANDARDS = ["c99", "c11", "c17", "c23", "gnu11", "gnu17", "gnu23"] as const;
// 0.17.0 (clang 22): C++20 in full, and C++23. "c++2a", saved by earlier versions, reads as c++20.
export const CXX_STANDARDS = ["c++11", "c++14", "c++17", "c++20", "c++23"] as const;
const CXX_RENAMED: Record<string, (typeof CXX_STANDARDS)[number]> = { "c++2a": "c++20" };
export const OPT_LEVELS = ["0", "1", "2"] as const;

/**
 * Who the app is set up for (the owner, 2026-12-15: first-year students and senior students or early
 * developers, equally). Learner is how ExecFlow has always been and is the default; Developer also
 * shows developer-only options. Ask developerTools(), never compare the value yourself.
 */
export const PROFILES = ["learner", "developer"] as const;
export type Profile = (typeof PROFILES)[number];

export interface Settings {
  /** Learner (default) or Developer: see PROFILES and developerTools(). */
  profile: Profile;
  /** Code font size in px, 12 to 20. */
  codeSize: number;
  lineWrapping: boolean;
  /** The suggestion list opens while typing; Ctrl+Space always opens it. */
  suggestOnTyping: boolean;
  /** The list opens with its top option picked, so Enter accepts it; off, Down or Up picks first (2026-10-28). */
  enterAcceptsTop: boolean;
  /** Running-time limit in seconds (time waiting for typed input doesn't count). */
  timeLimitS: number;
  /** Output kept before a run is stopped, in thousands of characters (1024 each). */
  outputLimitK: number;
  cStd: (typeof C_STANDARDS)[number];
  cxxStd: (typeof CXX_STANDARDS)[number];
  opt: (typeof OPT_LEVELS)[number];
  wall: boolean;
  wextra: boolean;
  /** Sync 60 s after the last edit while something is unsynced (used by the GitHub sync screens). */
  autoSync: boolean;
  /**
   * Vim keys in the editor (Developer only: vimKeysOn() says whether they are in use). The choice
   * is kept under Learner, where its switch is hidden and the keys are off.
   */
  vimMode: boolean;
}

/** Every setting but the profile: the ones a profile gives defaults for and the person may set. */
export type Preferences = Omit<Settings, "profile">;
type PreferenceKey = keyof Preferences;
/** Each profile's defaults. A test may pass its own table to createSettingsStore. */
export type ProfileDefaults = Readonly<Record<Profile, Readonly<Preferences>>>;

const LEARNER_DEFAULTS: Readonly<Preferences> = {
  // 15 px (the default since Deep Field, kept with JetBrains Mono in the Signal round and with Geist
  // Mono in Workbench: the approved previews were drawn at 15). A saved size stays as saved.
  codeSize: 15,
  lineWrapping: false,
  suggestOnTyping: true,
  // On for everyone, settings saved before it existed too (cleanSettings): the owner's request.
  enterAcceptsTop: true,
  timeLimitS: 15,
  outputLimitK: 512,
  cStd: "gnu11",
  cxxStd: "c++17",
  opt: "2",
  wall: true,
  wextra: false,
  autoSync: true,
  vimMode: false,
};

/**
 * Developer starts from the same defaults as Learner: the profile only shows developer-only
 * controls (the owner's brief, 2026-12-15: no other behaviour differs). A default that should
 * differ goes here, and it then reaches only the settings the person never set (the store's `own`).
 */
export const PROFILE_DEFAULTS: ProfileDefaults = { learner: LEARNER_DEFAULTS, developer: LEARNER_DEFAULTS };

export const DEFAULT_SETTINGS: Readonly<Settings> = { profile: "learner", ...LEARNER_DEFAULTS };

/**
 * The one gate for developer tooling: true under the Developer profile only. Every developer-only
 * control or feature asks this, so a learner never sees or loads one.
 */
export function developerTools(s: Pick<Settings, "profile">): boolean {
  return s.profile === "developer";
}

/** The Vim keys are in use: chosen, and developer tooling shown. */
export function vimKeysOn(s: Pick<Settings, "profile" | "vimMode">): boolean {
  return developerTools(s) && s.vimMode;
}

const PREFERENCE_KEYS = Object.keys(LEARNER_DEFAULTS) as PreferenceKey[];
const isPreferenceKey = (key: unknown): key is PreferenceKey => typeof key === "string" && (PREFERENCE_KEYS as string[]).includes(key);

export const LIMITS = {
  codeSize: [12, 20],
  timeLimitS: [1, 120],
  outputLimitK: [16, 4096],
} as const;

export const SETTINGS_KEY = "codeeditor:settings";

function clampInt(value: unknown, [min, max]: readonly [number, number], fallback: number): number {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
}

const oneOf = <T extends string>(list: readonly T[], value: unknown, fallback: T): T =>
  typeof value === "string" && (list as readonly string[]).includes(value) ? (value as T) : fallback;

const bool = (value: unknown, fallback: boolean) => (typeof value === "boolean" ? value : fallback);

/**
 * A complete, valid Settings object from anything (stored JSON, a form). An unknown profile is
 * Learner; a missing or odd value is that profile's default.
 */
export function cleanSettings(input: unknown, defaults: ProfileDefaults = PROFILE_DEFAULTS): Settings {
  const d = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const profile = oneOf(PROFILES, d.profile, "learner");
  const s = defaults[profile];
  return {
    profile,
    codeSize: clampInt(d.codeSize, LIMITS.codeSize, s.codeSize),
    lineWrapping: bool(d.lineWrapping, s.lineWrapping),
    suggestOnTyping: bool(d.suggestOnTyping, s.suggestOnTyping),
    enterAcceptsTop: bool(d.enterAcceptsTop, s.enterAcceptsTop),
    timeLimitS: clampInt(d.timeLimitS, LIMITS.timeLimitS, s.timeLimitS),
    outputLimitK: clampInt(d.outputLimitK, LIMITS.outputLimitK, s.outputLimitK),
    cStd: oneOf(C_STANDARDS, d.cStd, s.cStd),
    cxxStd: oneOf(CXX_STANDARDS, (typeof d.cxxStd === "string" && CXX_RENAMED[d.cxxStd]) || d.cxxStd, s.cxxStd),
    opt: oneOf(OPT_LEVELS, d.opt, s.opt),
    wall: bool(d.wall, s.wall),
    wextra: bool(d.wextra, s.wextra),
    autoSync: bool(d.autoSync, s.autoSync),
    vimMode: bool(d.vimMode, s.vimMode),
  };
}

export function buildOptions(s: Settings): BuildOptions {
  return {
    cStd: s.cStd,
    cxxStd: s.cxxStd,
    opt: s.opt,
    warnings: [...(s.wall ? ["-Wall"] : []), ...(s.wextra ? ["-Wextra"] : [])],
  };
}

export function runLimits(s: Settings): { timeoutMs: number; outputCap: number } {
  return { timeoutMs: s.timeLimitS * 1000, outputCap: s.outputLimitK * 1024 };
}

type Listener = (settings: Settings, previous: Settings) => void;

export interface SettingsStore {
  get(): Settings;
  update(patch: Partial<Settings>): Settings;
  onChange(listener: Listener): () => void;
}

/**
 * The stored entry is the flat object 0.37.0 wrote (every value, so an older build still reads it)
 * plus `profile` and `own`: the settings the person set themselves. Those keep their value whatever
 * the profile; every other setting is the profile's default, so a switch of profile never overwrites
 * a choice. An entry saved before profiles has no `own`: its values that differ from the defaults
 * of the time (Learner's) are the person's; one equal to a default can't be told from untouched, so
 * it follows the profile (today the two profiles' defaults are the same, so nothing changes).
 */
export function createSettingsStore(
  storage: Pick<Storage, "getItem" | "setItem"> | null = safeLocalStorage(),
  defaults: ProfileDefaults = PROFILE_DEFAULTS,
): SettingsStore {
  let own = new Set<PreferenceKey>();
  let current = read();
  const listeners = new Set<Listener>();

  /** The profile's defaults under the person's own settings, cleaned. */
  function resolve(from: Record<string, unknown>): Settings {
    const profile = oneOf(PROFILES, from.profile, "learner");
    const chosen = Object.fromEntries([...own].map((k) => [k, from[k]]));
    return cleanSettings({ ...defaults[profile], ...chosen, profile }, defaults);
  }

  function read(): Settings {
    let raw: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(storage?.getItem(SETTINGS_KEY) ?? "{}");
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) raw = parsed as Record<string, unknown>;
    } catch {
      // unreadable: the defaults, nothing of the person's
    }
    if (Array.isArray(raw.own)) {
      own = new Set(raw.own.filter(isPreferenceKey));
    } else {
      const saved = cleanSettings({ ...raw, profile: "learner" }, defaults);
      own = new Set(PREFERENCE_KEYS.filter((k) => k in raw && saved[k] !== defaults.learner[k]));
    }
    return resolve(raw);
  }

  return {
    get: () => ({ ...current }),
    update(patch) {
      const previous = current;
      for (const key of Object.keys(patch)) if (isPreferenceKey(key)) own.add(key);
      current = resolve({ ...current, ...patch });
      try {
        storage?.setItem(SETTINGS_KEY, JSON.stringify({ ...current, own: PREFERENCE_KEYS.filter((k) => own.has(k)) }));
      } catch {
        // storage blocked: the change lasts for this visit
      }
      for (const listener of [...listeners]) listener({ ...current }, previous);
      return { ...current };
    },
    onChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}
