import { render, type RenderResult } from "@testing-library/preact";
import type { VNode } from "preact";
import { SettingsProvider } from "./settings-context";
import { SETTINGS_STORAGE_KEY, type Settings } from "./settings";

/** Renders `ui` inside a real SettingsProvider, optionally seeding localStorage first so the
 * provider's first render reads specific settings values. */
export function renderWithSettings(
  ui: VNode,
  initialSettings?: Partial<Settings>
): RenderResult {
  if (initialSettings) {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(initialSettings));
  }
  return render(<SettingsProvider>{ui}</SettingsProvider>);
}
