import { useEffect, useRef, useState } from "preact/hooks";

/**
 * The value `load` resolves to, or null until then. Loading starts once `wanted` is true. `onError`
 * runs if it fails, and a later change of `wanted` to true tries again. Neither function
 * needs a stable identity: `onError` is the latest one when the load fails.
 */
export function useLazy<T>(load: () => Promise<T>, wanted: boolean, onError?: () => void): T | null {
  const [loaded, setLoaded] = useState<{ value: T } | null>(null);
  const needed = wanted && loaded === null;
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  });

  useEffect(() => {
    if (!needed) return;
    let live = true;
    load().then(
      (value) => {
        if (live) setLoaded({ value });
      },
      () => {
        if (live) onErrorRef.current?.();
      }
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needed]);

  return loaded && loaded.value;
}
