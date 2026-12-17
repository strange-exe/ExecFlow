import { describe, expect, it } from "vitest";
import {
  buildOptions, cleanSettings, createSettingsStore, DEFAULT_SETTINGS, developerTools, PROFILE_DEFAULTS, PROFILES, runLimits, SETTINGS_KEY, vimKeysOn,
} from "./settings";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data };
}

describe("settings", () => {
  it("defaults are 15 px code, 15 s, 512 Ki characters, gnu11, c++17, -O2 and -Wall", () => {
    expect(DEFAULT_SETTINGS.codeSize).toBe(15);
    expect(runLimits(DEFAULT_SETTINGS)).toEqual({ timeoutMs: 15_000, outputCap: 512 * 1024 });
    expect(buildOptions(DEFAULT_SETTINGS)).toEqual({ cStd: "gnu11", cxxStd: "c++17", opt: "2", warnings: ["-Wall"] });
  });

  it("reads settings stored with an old defines key (plan-v2 P4): it is dropped, the rest kept, no -D built", () => {
    const old = { codeSize: 17, cStd: "c99", wextra: true, defines: ["DEBUG=1"], buildDefines: "N=3" };
    const storage = memoryStorage({ [SETTINGS_KEY]: JSON.stringify(old) });
    const s = createSettingsStore(storage).get();
    expect(s).toEqual({ ...DEFAULT_SETTINGS, codeSize: 17, cStd: "c99", wextra: true });
    expect(s).not.toHaveProperty("defines");
    expect(buildOptions(s)).toEqual({ cStd: "c99", cxxStd: "c++17", opt: "2", warnings: ["-Wall", "-Wextra"] });
    expect(buildOptions(s)).not.toHaveProperty("defines");
  });

  it("clamps numbers and drops values it doesn't know", () => {
    const s = cleanSettings({ codeSize: 99, timeLimitS: "0", outputLimitK: -5, cStd: "c29", opt: "3", wall: "yes", extra: true });
    expect(s.codeSize).toBe(20);
    expect(s.timeLimitS).toBe(1);
    expect(s.outputLimitK).toBe(16);
    expect(s.cStd).toBe("gnu11");
    expect(s.opt).toBe("2");
    expect(s.wall).toBe(true);
    expect(s).not.toHaveProperty("extra");
  });

  // 0.17.0 (clang 22): C++20 is itself, and C++23 and C23 are offered.
  it("reads a saved c++2a as c++20, keeps the new standards, and still drops unknown ones", () => {
    expect(cleanSettings({ cxxStd: "c++2a" }).cxxStd).toBe("c++20");
    expect(cleanSettings({ cxxStd: "c++23", cStd: "c23" })).toMatchObject({ cxxStd: "c++23", cStd: "c23" });
    expect(cleanSettings({ cxxStd: "c++26" }).cxxStd).toBe("c++17");
  });

  it("keeps suggestions while typing on unless a stored false says otherwise", () => {
    expect(DEFAULT_SETTINGS.suggestOnTyping).toBe(true);
    expect(cleanSettings({}).suggestOnTyping).toBe(true);
    expect(cleanSettings({ suggestOnTyping: false }).suggestOnTyping).toBe(false);
    for (const odd of ["false", 0, null, "off"]) expect(cleanSettings({ suggestOnTyping: odd }).suggestOnTyping, String(odd)).toBe(true);
    const storage = memoryStorage();
    createSettingsStore(storage).update({ suggestOnTyping: false });
    expect(createSettingsStore(storage).get().suggestOnTyping).toBe(false);
  });

  // The owner's request (2026-10-28): on by default, and settings saved before the key existed get it on.
  it("keeps Enter accepts the top suggestion on unless a stored false says otherwise, for settings saved before it existed too", () => {
    expect(DEFAULT_SETTINGS.enterAcceptsTop).toBe(true);
    expect(cleanSettings({}).enterAcceptsTop).toBe(true);
    expect(cleanSettings({ enterAcceptsTop: false }).enterAcceptsTop).toBe(false);
    for (const odd of ["false", 0, null, "off"]) expect(cleanSettings({ enterAcceptsTop: odd }).enterAcceptsTop, String(odd)).toBe(true);
    const saved = memoryStorage({ [SETTINGS_KEY]: JSON.stringify({ codeSize: 14, suggestOnTyping: false }) });
    expect(createSettingsStore(saved).get()).toMatchObject({ codeSize: 14, suggestOnTyping: false, enterAcceptsTop: true });
    const storage = memoryStorage();
    createSettingsStore(storage).update({ enterAcceptsTop: false });
    expect(createSettingsStore(storage).get().enterAcceptsTop).toBe(false);
  });

  it("survives broken stored data and keeps updates", () => {
    const storage = memoryStorage({ [SETTINGS_KEY]: "{not json" });
    const store = createSettingsStore(storage);
    expect(store.get()).toEqual(DEFAULT_SETTINGS);
    let seen = 0;
    store.onChange((now, before) => {
      seen++;
      expect(before.codeSize).toBe(15);
      expect(now.codeSize).toBe(16);
    });
    store.update({ codeSize: 16, wextra: true });
    expect(seen).toBe(1);
    expect(JSON.parse(storage.data.get(SETTINGS_KEY)!)).toMatchObject({ codeSize: 16, wextra: true });
    expect(buildOptions(store.get()).warnings).toEqual(["-Wall", "-Wextra"]);
  });
});

// ---------------------------------------------------------------- profiles (Learner and Developer)

/** 0.37.0's defaults, written out: the Learner profile must keep every one of them. */
const DEFAULTS_0_37 = {
  codeSize: 15, lineWrapping: false, suggestOnTyping: true, enterAcceptsTop: true, timeLimitS: 15, outputLimitK: 512,
  cStd: "gnu11", cxxStd: "c++17", opt: "2", wall: true, wextra: false, autoSync: true,
};

/** A settings entry exactly as 0.37.0 wrote it: every key, some changed by the person. */
const SAVED_0_37 = { ...DEFAULTS_0_37, codeSize: 18, lineWrapping: true, timeLimitS: 30, cStd: "c17", wextra: true, autoSync: false };

describe("profiles", () => {
  it("starts as Learner with exactly 0.37.0's defaults, and the Vim keys off", () => {
    expect(PROFILES).toEqual(["learner", "developer"]);
    expect(DEFAULT_SETTINGS).toEqual({ ...DEFAULTS_0_37, profile: "learner", vimMode: false });
    expect(createSettingsStore(memoryStorage()).get()).toEqual(DEFAULT_SETTINGS);
    expect(PROFILE_DEFAULTS.learner).toEqual({ ...DEFAULTS_0_37, vimMode: false });
  });

  it("reads a 0.37.0 entry unchanged: every saved value, as Learner, Vim keys off", () => {
    const store = createSettingsStore(memoryStorage({ [SETTINGS_KEY]: JSON.stringify(SAVED_0_37) }));
    expect(store.get()).toEqual({ ...SAVED_0_37, profile: "learner", vimMode: false });
    expect(developerTools(store.get())).toBe(false);
    expect(buildOptions(store.get())).toEqual({ cStd: "c17", cxxStd: "c++17", opt: "2", warnings: ["-Wall", "-Wextra"] });
    expect(runLimits(store.get())).toEqual({ timeoutMs: 30_000, outputCap: 512 * 1024 });
  });

  it("falls back to Learner for an unknown or odd profile value, keeping the rest", () => {
    for (const odd of ["Developer", "expert", "", 1, null, true, ["developer"], { developer: true }]) {
      const store = createSettingsStore(memoryStorage({ [SETTINGS_KEY]: JSON.stringify({ ...SAVED_0_37, profile: odd }) }));
      expect(store.get().profile, JSON.stringify(odd)).toBe("learner");
      expect(store.get().codeSize, JSON.stringify(odd)).toBe(18);
      expect(cleanSettings({ profile: odd }).profile, JSON.stringify(odd)).toBe("learner");
    }
    expect(cleanSettings({ profile: "developer" }).profile).toBe("developer");
  });

  it("asks one gate whether developer tooling is shown: the Developer profile only", () => {
    expect(developerTools({ profile: "learner" })).toBe(false);
    expect(developerTools({ profile: "developer" })).toBe(true);
    expect(developerTools(cleanSettings({ profile: "teacher" }))).toBe(false);
  });

  it("uses the Vim keys only under Developer: a Vim choice kept while Learner is not active", () => {
    expect(vimKeysOn({ profile: "developer", vimMode: true })).toBe(true);
    expect(vimKeysOn({ profile: "developer", vimMode: false })).toBe(false);
    expect(vimKeysOn({ profile: "learner", vimMode: true })).toBe(false);
    // Odd stored values are off.
    for (const odd of ["true", 1, null]) expect(cleanSettings({ profile: "developer", vimMode: odd }).vimMode, String(odd)).toBe(false);
  });

  it("switching profile keeps every setting the person changed, both ways, and the Vim choice too", () => {
    const storage = memoryStorage();
    const store = createSettingsStore(storage);
    store.update({ codeSize: 19, wextra: true, suggestOnTyping: false });
    store.update({ profile: "developer" });
    store.update({ vimMode: true });
    expect(store.get()).toMatchObject({ profile: "developer", codeSize: 19, wextra: true, suggestOnTyping: false, vimMode: true });
    store.update({ profile: "learner" });
    expect(store.get()).toMatchObject({ profile: "learner", codeSize: 19, wextra: true, suggestOnTyping: false, vimMode: true });
    expect(vimKeysOn(store.get())).toBe(false);
    // And after a reload.
    const again = createSettingsStore(storage);
    expect(again.get()).toEqual(store.get());
    again.update({ profile: "developer" });
    expect(vimKeysOn(again.get())).toBe(true);
  });

  it("a profile's defaults reach only the settings the person never set (a Developer table that differs)", () => {
    const developer = { ...PROFILE_DEFAULTS.learner, wextra: true, timeLimitS: 60, lineWrapping: true };
    const table = { learner: PROFILE_DEFAULTS.learner, developer };
    const storage = memoryStorage();
    const store = createSettingsStore(storage, table);
    // The person turns wrapping off by hand (it is already off: still their choice) and sets 20 s.
    store.update({ lineWrapping: false, timeLimitS: 20 });
    store.update({ profile: "developer" });
    expect(store.get()).toMatchObject({ wextra: true, timeLimitS: 20, lineWrapping: false });
    store.update({ profile: "learner" });
    expect(store.get()).toMatchObject({ wextra: false, timeLimitS: 20, lineWrapping: false });
    // A reload keeps the same split between the person's settings and the profile's.
    const again = createSettingsStore(storage, table);
    again.update({ profile: "developer" });
    expect(again.get()).toMatchObject({ wextra: true, timeLimitS: 20, lineWrapping: false });
  });

  it("an entry saved before profiles: only values that differ from the defaults count as the person's own", () => {
    const developer = { ...PROFILE_DEFAULTS.learner, wextra: true, codeSize: 13 };
    const store = createSettingsStore(memoryStorage({ [SETTINGS_KEY]: JSON.stringify(SAVED_0_37) }), { learner: PROFILE_DEFAULTS.learner, developer });
    store.update({ profile: "developer" });
    // codeSize 18 and wextra true were changed in 0.37.0: kept. wall (true, the default) follows the profile.
    expect(store.get()).toMatchObject({ codeSize: 18, wextra: true, lineWrapping: true, timeLimitS: 30, cStd: "c17", autoSync: false });
  });

  it("stores the profile and the list of the person's own settings beside the values 0.37.0 reads", () => {
    const storage = memoryStorage();
    const store = createSettingsStore(storage);
    store.update({ profile: "developer" });
    store.update({ codeSize: 16 });
    const saved = JSON.parse(storage.data.get(SETTINGS_KEY)!);
    expect(saved).toEqual({ ...DEFAULTS_0_37, codeSize: 16, profile: "developer", vimMode: false, own: ["codeSize"] });
    // An odd own list is ignored entry by entry.
    const odd = createSettingsStore(memoryStorage({ [SETTINGS_KEY]: JSON.stringify({ ...saved, own: ["codeSize", "profile", "nope", 3] }) }));
    expect(odd.get()).toMatchObject({ codeSize: 16, profile: "developer" });
  });

  it("tells listeners about a profile switch like any other change", () => {
    const store = createSettingsStore(memoryStorage());
    const seen: [string, string][] = [];
    store.onChange((now, before) => seen.push([before.profile, now.profile]));
    store.update({ profile: "developer" });
    expect(seen).toEqual([["learner", "developer"]]);
  });
});
