import { describe, expect, it } from "vitest";
import {
  decodeSettings,
  defaultSettings,
  migrateSettings,
  SETTINGS_VERSION,
} from "@/lib/settings";

describe("settings migration", () => {
  it("defaults missing PhoneAgent settings without rewriting old stored data", () => {
    expect(decodeSettings('{"version":1,"settings":{}}').phoneAgent).toEqual({ maxSteps: 30, timeoutSeconds: 600 });
  });
  it.each([
    { maxSteps: 0 }, { maxSteps: 501 }, { maxSteps: 1.5 }, { maxSteps: "30" }, { maxSteps: true },
    { timeoutSeconds: 0 }, { timeoutSeconds: 59 }, { timeoutSeconds: 7201 }, { timeoutSeconds: 61 }, { timeoutSeconds: "600" },
  ])("rejects invalid PhoneAgent limits: %j", (phoneAgent) => {
    expect(() => decodeSettings(JSON.stringify({ version: 1, settings: { phoneAgent } }))).toThrow("settings.invalidField");
  });
  it("passes the current version through untouched", () => {
    const stored = { recording: { openAfterSave: false } };
    expect(migrateSettings(SETTINGS_VERSION, stored)).toEqual(stored);
    expect(
      decodeSettings(
        JSON.stringify({ version: SETTINGS_VERSION, settings: stored }),
      ),
    ).toEqual({ ...defaultSettings(), recording: { openAfterSave: false } });
  });

  it("refuses a newer version instead of guessing its fields", () => {
    expect(() =>
      migrateSettings(SETTINGS_VERSION + 1, { general: {} }),
    ).toThrow("settings.unsupportedVersion");
    expect(() =>
      decodeSettings(
        JSON.stringify({ version: SETTINGS_VERSION + 1, settings: {} }),
      ),
    ).toThrow("settings.unsupportedVersion");
  });

  it("refuses an older version while no migration step exists for it", () => {
    expect(() => migrateSettings(SETTINGS_VERSION - 1, {})).toThrow(
      "settings.unsupportedVersion",
    );
  });

  it.each([undefined, null, "1", 1.5, Number.NaN])(
    "refuses a non-version envelope field: %p",
    (version) => {
      expect(() => migrateSettings(version, {})).toThrow("settings.unsupportedVersion");
    },
  );

  it("keeps rejecting a malformed settings body after the version check", () => {
    expect(() => migrateSettings(SETTINGS_VERSION, null)).toThrow(
      "settings.invalidFormat",
    );
    expect(() => migrateSettings(SETTINGS_VERSION, [])).toThrow("settings.invalidFormat");
  });
});
