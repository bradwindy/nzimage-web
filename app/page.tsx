import { useEffect, useMemo, useRef, useState } from "react";
import styles from "./page.module.css";
import { fetchNZImages, screenMaxDim, type NZImage } from "@/lib/nz-image";
import { useSettings } from "@/lib/settings-context";
import { InfoPanel } from "@/components/InfoPanel";
import { SettingsRoot, type SettingsRootHandle } from "@/components/SettingsRoot";
import { LoadingOverlay } from "@/components/LoadingOverlay";
import { WelcomeModal } from "@/components/WelcomeModal";

const RETRY_DELAY_MS = 1000; // first retry after a failure, doubling per consecutive failure
const MAX_RETRY_DELAY_MS = 60_000;
const DECODE_FAILURES_BEFORE_BACKOFF = 3; // a few broken thumbnails in a row are normal
const QUEUE_SIZE = 5; // images buffered ahead of the one on screen
const BATCH_WAIT_MS = 20_000; // longest the producer waits on one batch's slowest image
const PRELOAD_TIMEOUT_MS = 240_000; // an image still loading after this is dropped (the converter takes up to 180 s)
const SLEEP_POLL_MS = 500; // granularity for picking up a shortened interval mid-wait

type QueueEntry = { image: NZImage; element: HTMLImageElement };

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timeoutId = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timeoutId);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true }
    );
  });
}

// Re-checks `getMs()` every poll instead of sleeping the full duration up front, so a shortened
// interval (changed mid-wait via settings) takes effect within one poll tick rather than only on
// the next cycle.
async function sleepInterval(signal: AbortSignal, getMs: () => number): Promise<void> {
  const start = Date.now();
  for (;;) {
    const elapsed = Date.now() - start;
    const target = getMs();
    if (elapsed >= target) return;
    await sleep(Math.min(SLEEP_POLL_MS, target - elapsed), signal);
  }
}

// Downloads and decodes `url`. Gives up after PRELOAD_TIMEOUT_MS, or when `signal` aborts, and
// then clears `src` so the browser drops the download.
function preloadImage(url: string, signal: AbortSignal): Promise<HTMLImageElement> {
  const img = new window.Image();
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timeoutId);
      signal.removeEventListener("abort", stop);
      img.src = "";
      reject(new DOMException("Image load stopped", "AbortError"));
    };
    const timeoutId = setTimeout(stop, PRELOAD_TIMEOUT_MS);
    if (signal.aborted) {
      stop();
      return;
    }
    signal.addEventListener("abort", stop, { once: true });
    img.src = url;
    img.decode().then(
      () => {
        clearTimeout(timeoutId);
        signal.removeEventListener("abort", stop);
        resolve(img);
      },
      (error) => {
        clearTimeout(timeoutId);
        signal.removeEventListener("abort", stop);
        reject(error);
      }
    );
  });
}

// Resolves when `promise` settles or after `ms`, whichever is first, and clears its timer.
function settleWithin(promise: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timeoutId = setTimeout(resolve, ms);
    const done = () => {
      clearTimeout(timeoutId);
      resolve();
    };
    promise.then(done, done);
  });
}

// A one-shot gate that can be awaited and re-opened; condition-variable style.
function createGate() {
  let open!: () => void;
  let promise = new Promise<void>((r) => (open = r));
  return {
    wait: () => promise,
    open: () => {
      open();
      promise = new Promise<void>((r) => (open = r));
    },
  };
}

export default function Home() {
  const { settings } = useSettings();
  const [displayed, setDisplayed] = useState<NZImage | null>(null);
  const settingsRootRef = useRef<SettingsRootHandle>(null);

  // Read inside the async loop via `.current` so an interval change doesn't need to tear down and
  // restart the producer/consumer (which would abort in-flight fetches and drop the buffer).
  const settingsRef = useRef(settings);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  // Hidden-collection changes DO restart the loop (rare/deliberate; flushes queued now-hidden
  // images and refetches with the new exclude set). Sorted so key order doesn't spuriously churn.
  const hiddenKey = useMemo(
    () => [...settings.hiddenCollections].sort().join("|"),
    [settings.hiddenCollections]
  );

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let cancelled = false;

    const queue: QueueEntry[] = [];
    const hasItem = createGate(); // opened after an item is pushed
    const hasSpace = createGate(); // opened after an item is shifted
    const becameVisible = createGate(); // opened when the tab becomes visible again

    // Both loops pause while the tab is hidden so background tabs don't spend the Worker's daily
    // request budget. They only ever wait on the gate, so resuming can't start a second loop.
    const isHidden = () => document.visibilityState === "hidden";
    const onVisibilityChange = () => {
      if (!isHidden()) becameVisible.open();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    // Producer: keep the queue filled to QUEUE_SIZE with decoded images. `inFlight` counts images
    // still decoding, which hold their queue slot until they settle.
    let inFlight = 0;
    (async function produce() {
      let retryDelayMs = RETRY_DELAY_MS;
      let decodeFailures = 0; // in a row, in the order decodes settle
      let backOffPending = false; // set by a decode failure, even one that settles late
      let decodedSinceCheck = false;
      const backOff = async () => {
        await sleep(retryDelayMs, signal).catch(() => {});
        retryDelayMs = Math.min(retryDelayMs * 2, MAX_RETRY_DELAY_MS);
      };
      while (!cancelled) {
        // Block while every slot is queued or decoding; wake when one frees up.
        while (!cancelled && queue.length + inFlight >= QUEUE_SIZE) await hasSpace.wait();
        while (!cancelled && isHidden()) await becameVisible.wait();
        if (cancelled) return;
        // Back off while images keep failing to decode (their hosts are down), even if a few in
        // between work. Only a batch with no such run of failures resets the backoff.
        if (backOffPending) {
          backOffPending = false;
          decodedSinceCheck = false;
          await backOff();
          if (cancelled) return;
        } else if (decodedSinceCheck) {
          decodedSinceCheck = false;
          retryDelayMs = RETRY_DELAY_MS;
        }

        // Ask for every free slot at once: one request fills the queue on a first visit, and the
        // images then download in parallel instead of one after another.
        const wanted = QUEUE_SIZE - queue.length - inFlight;
        const images = (
          await fetchNZImages({
            signal,
            n: wanted,
            exclude: settingsRef.current.hiddenCollections,
            // Read per request, so a move to a bigger or sharper screen gets bigger images.
            maxDim: screenMaxDim(),
          }).catch(() => [] as NZImage[])
        ).slice(0, wanted);
        if (cancelled) return;
        // Back off exponentially when the API fails, or when images keep failing to decode (above),
        // so neither can burn the shared daily Worker request budget. An odd broken image is
        // skipped at once.
        if (images.length === 0) {
          decodeFailures = 0;
          await backOff();
          continue;
        }
        inFlight += images.length;
        // Each image joins the queue as soon as it decodes, so a slow one doesn't hold up the rest.
        const settled = images.map((image) =>
          preloadImage(image.largeThumbnailUrl, signal)
            .then(
              (element) => {
                if (cancelled) return;
                queue.push({ image, element });
                hasItem.open();
                decodeFailures = 0;
                decodedSinceCheck = true;
              },
              () => {
                decodeFailures++;
                if (decodeFailures >= DECODE_FAILURES_BEFORE_BACKOFF) backOffPending = true;
              }
            )
            .finally(() => {
              inFlight--;
              hasSpace.open();
            })
        );
        // Wait for the batch, but not for long on a straggler (a converter-routed master can take
        // minutes): it keeps its slot and joins the queue when it decodes, while the loop refills
        // the other slots.
        await settleWithin(Promise.all(settled), BATCH_WAIT_MS);
      }
    })();

    // Consumer: show the head of the queue every settingsRef.current.intervalMs.
    (async function consume() {
      while (!cancelled) {
        while (!cancelled && queue.length === 0) await hasItem.wait();
        while (!cancelled && isHidden()) await becameVisible.wait();
        if (cancelled) return;

        const entry = queue.shift()!;
        hasSpace.open();

        // Belt-and-suspenders: covers the race where the queue was filled just before a
        // hidden-collections change and the effect restart (below) hasn't drained it yet.
        if (
          entry.image.displayCollection &&
          settingsRef.current.hiddenCollections.includes(entry.image.displayCollection)
        ) {
          continue;
        }

        setDisplayed(entry.image);
        await sleepInterval(signal, () => settingsRef.current.intervalMs).catch(() => {});
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      hasItem.open(); // wake any waiting loop so it observes `cancelled`
      hasSpace.open();
      becameVisible.open();
    };
  }, [hiddenKey]);

  return (
    <main
      className={styles.main}
      onContextMenu={(e) => {
        if (!settings.hideChromeUntilInteract) return;
        e.preventDefault();
        settingsRootRef.current?.reveal();
      }}
    >
      <div className={styles.frame}>
        {displayed ? (
          <div className={styles.imageWrapper}>
            <img className={styles.image} src={displayed.largeThumbnailUrl} alt={displayed.title} />
            {settings.showInfoPanel && (
              <div className={styles.text}>
                <InfoPanel image={displayed} />
              </div>
            )}
          </div>
        ) : (
          <LoadingOverlay />
        )}
      </div>
      <SettingsRoot ref={settingsRootRef} />
      <WelcomeModal />
    </main>
  );
}
