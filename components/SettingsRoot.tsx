import { createElement, type Ref } from "preact";
import { useCallback, useEffect, useImperativeHandle, useState } from "preact/hooks";
import { SettingsButton } from "./SettingsButton";
import styles from "./SettingsRoot.module.css";
import { useSettings } from "@/lib/settings-context";
import { useLazy } from "@/lib/use-lazy";

export interface SettingsRootHandle {
  reveal: () => void;
}

const REVEAL_DURATION_MS = 4000;

const loadSettingsModal = () => import("./SettingsModal").then((m) => m.SettingsModal);

export function SettingsRoot({ ref }: { ref?: Ref<SettingsRootHandle> }) {
  const { settings } = useSettings();
  const [isOpen, setIsOpen] = useState(false);
  const [hasOpened, setHasOpened] = useState(false);
  // Loaded at start rather than on click, because a tab can stay open for days and a new
  // deploy removes the old files. If a click's load fails anyway, reloading picks up the new files.
  const [loadFailed, setLoadFailed] = useState(false);
  const settingsModal = useLazy(loadSettingsModal, isOpen || !loadFailed, () => {
    setLoadFailed(true);
    setIsOpen(false);
    if (isOpen && navigator.onLine) window.location.reload();
  });
  const [chromeVisible, setChromeVisible] = useState(!settings.hideChromeUntilInteract);
  // Bumped by reveal() to restart the hide countdown; belongs in this effect's deps rather than
  // being read inside a callback, which would risk seeing a stale `isOpen` the same tick `isOpen`
  // itself changes (e.g. right after closing the modal).
  const [revealToken, setRevealToken] = useState(0);

  useEffect(() => {
    if (isOpen || !settings.hideChromeUntilInteract) {
      setChromeVisible(true);
      return;
    }
    setChromeVisible(true);
    const timer = setTimeout(() => setChromeVisible(false), REVEAL_DURATION_MS);
    return () => clearTimeout(timer);
  }, [isOpen, settings.hideChromeUntilInteract, revealToken]);

  const reveal = useCallback(() => setRevealToken((t) => t + 1), []);

  useImperativeHandle(ref ?? null, () => ({ reveal }), [reveal]);

  // Keyboard fallback for the right-click reveal gesture, which has no touch/keyboard equivalent.
  useEffect(() => {
    if (!settings.hideChromeUntilInteract) return;
    const handler = () => reveal();
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [settings.hideChromeUntilInteract, reveal]);

  function open() {
    setHasOpened(true);
    setIsOpen(true);
  }

  const visible = chromeVisible || isOpen;

  return (
    <>
      <SettingsButton visible={visible} onClick={open} />
      {settingsModal &&
        hasOpened &&
        createElement(settingsModal, { isOpen, onClose: () => setIsOpen(false) })}
      {!visible && (
        // Touch fallback for the right-click reveal gesture: a small always-tappable hotspot.
        <button
          type="button"
          aria-label="Show settings"
          className={styles.revealHotspot}
          onClick={reveal}
        />
      )}
    </>
  );
}
