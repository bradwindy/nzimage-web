import { createElement } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import styles from "./page.module.css";
import { QUEUE_SIZE } from "@/lib/first-images";
import { fetchNZImages, screenMaxDim, type NZImage } from "@/lib/nz-image";
import { useSettings } from "@/lib/settings-context";
import { useLazy } from "@/lib/use-lazy";
import { hasSeenWelcome } from "@/lib/welcome";
import { InfoPanel } from "@/components/InfoPanel";
import { SettingsRoot, type SettingsRootHandle } from "@/components/SettingsRoot";
import { LoadingOverlay } from "@/components/LoadingOverlay";

const RETRY_DELAY_MS = 1000; // first retry after a failure, doubling per consecutive failure
const MAX_RETRY_DELAY_MS = 60_000;
const FAILURES_BEFORE_BACKOFF = 3; // a few broken images in a row are normal
const REFILL_SIZE = 2; // free slots to wait for before asking for more, so one request fills several
const BATCH_WAIT_MS = 20_000; // longest the producer waits on one batch's slowest image
const PRELOAD_TIMEOUT_MS = 240_000; // an image still loading after this is dropped (the converter takes up to 180 s)
const DECODE_LEAD_MS = 1000; // how long before its turn the next photo starts decoding
const DECODE_WAIT_MS = 10_000; // an image still decoding after this is shown anyway

// The queue holds downloaded images that are not decoded yet. A decoded photo takes 4 bytes a pixel
// (50 to 180 MB for the large ones), so each is decoded only just before it is shown.
type Slide = { image: NZImage; element: HTMLImageElement };

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timeoutId);
      reject(new DOMException("Aborted", "AbortError"));
    };
    const timeoutId = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

// Drops the image's data now, or stops its download. Otherwise the browser keeps both until it next
// collects garbage, which an idle page rarely does.
function release(element: HTMLImageElement): void {
  element.onload = element.onerror = null;
  element.src = "";
}

// Downloads `url` without decoding it. Gives up after PRELOAD_TIMEOUT_MS, or when `signal` aborts.
function preloadImage(url: string, signal: AbortSignal): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Image load stopped", "AbortError"));
      return;
    }
    const element = new Image();
    const settle = () => {
      clearTimeout(timeoutId);
      signal.removeEventListener("abort", stop);
      element.onload = element.onerror = null;
    };
    const stop = () => {
      settle();
      release(element);
      reject(new DOMException("Image load stopped", "AbortError"));
    };
    const timeoutId = setTimeout(stop, PRELOAD_TIMEOUT_MS);
    signal.addEventListener("abort", stop, { once: true });
    element.onload = () => {
      settle();
      resolve(element);
    };
    element.onerror = () => {
      settle();
      reject(new Error("Image failed to load"));
    };
    element.src = url;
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

/** Decodes `element`, and says how that went. "slow" is still decoding after DECODE_WAIT_MS. */
async function decode(element: HTMLImageElement): Promise<"done" | "failed" | "slow"> {
  let result: "done" | "failed" | "slow" = "slow";
  await settleWithin(
    element.decode().then(
      () => (result = "done"),
      () => (result = "failed")
    ),
    DECODE_WAIT_MS
  );
  return result;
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

/**
 * Shows the very element that was downloaded and decoded, so the browser never fetches or decodes
 * the photo again for a second <img>, and frees it as soon as the next one replaces it.
 */
function Photo({ element }: { element: HTMLImageElement }) {
  const hostRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    hostRef.current!.replaceChildren(element);
    return () => release(element);
  }, [element]);
  return <div ref={hostRef} className={styles.photo} />;
}

const loadWelcomeModal = () => import("@/components/WelcomeModal").then((m) => m.WelcomeModal);

export default function Home() {
  const { settings } = useSettings();
  const [displayed, setDisplayed] = useState<Slide | null>(null);
  const [showWelcome] = useState(() => !hasSeenWelcome());
  const welcomeModal = useLazy(loadWelcomeModal, showWelcome);
  const settingsRootRef = useRef<SettingsRootHandle>(null);

  // Read inside the async loop via `.current` so an interval change doesn't need to tear down and
  // restart the producer/consumer (which would abort in-flight fetches and drop the buffer).
  const settingsRef = useRef(settings);
  // Ends the consumer's current wait early so it re-reads the interval.
  const recheckIntervalRef = useRef<() => void>(() => {});
  useEffect(() => {
    settingsRef.current = settings;
    recheckIntervalRef.current();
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

    const queue: Slide[] = [];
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

    // Producer: keep the queue filled to QUEUE_SIZE with downloaded images. `inFlight` counts images
    // still loading, which hold their queue slot until they settle.
    let inFlight = 0;
    let backOffPending = false; // set by a run of failures, even one that settles late
    let undecodable = 0; // in a row, among images that did download
    (async function produce() {
      let retryDelayMs = RETRY_DELAY_MS;
      let loadFailures = 0; // in a row, in the order loads settle
      let loadedSinceCheck = false;
      const backOff = async () => {
        await sleep(retryDelayMs, signal).catch(() => {});
        retryDelayMs = Math.min(retryDelayMs * 2, MAX_RETRY_DELAY_MS);
      };
      while (!cancelled) {
        // Block until REFILL_SIZE slots are neither queued nor loading. One free slot is enough
        // when at most one photo is ready, so a few slow downloads can't hold the slideshow up.
        const slotsNeeded = () => (queue.length <= 1 ? 1 : REFILL_SIZE);
        while (!cancelled && QUEUE_SIZE - queue.length - inFlight < slotsNeeded()) await hasSpace.wait();
        while (!cancelled && isHidden()) await becameVisible.wait();
        if (cancelled) return;
        // Back off while images keep failing (their hosts are down), even if a few in
        // between work. Only a batch with no such run of failures resets the backoff.
        if (backOffPending) {
          backOffPending = false;
          loadedSinceCheck = false;
          await backOff();
          if (cancelled) return;
        } else if (loadedSinceCheck) {
          loadedSinceCheck = false;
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
        // Back off exponentially when the API fails, or when images keep failing (above),
        // so neither can burn the shared daily Worker request budget. An odd broken image is
        // skipped at once.
        if (images.length === 0) {
          loadFailures = 0;
          await backOff();
          continue;
        }
        inFlight += images.length;
        // Each image joins the queue as soon as it loads, so a slow one doesn't hold up the rest.
        const settled = images.map((image) =>
          preloadImage(image.largeThumbnailUrl, signal)
            .then(
              (element) => {
                if (cancelled) {
                  release(element);
                  return;
                }
                queue.push({ image, element });
                hasItem.open();
                loadFailures = 0;
                loadedSinceCheck = true;
              },
              () => {
                loadFailures++;
                if (loadFailures >= FAILURES_BEFORE_BACKOFF) backOffPending = true;
              }
            )
            .finally(() => {
              inFlight--;
              hasSpace.open();
            })
        );
        // Wait for the batch, but not for long on a straggler (a converter-routed master can take
        // minutes): it keeps its slot and joins the queue when it loads, while the loop refills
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

        const slide = queue.shift()!;
        hasSpace.open();

        // Covers the gap between hiding a collection and the effect restart (below) emptying the queue.
        if (
          slide.image.displayCollection &&
          settingsRef.current.hiddenCollections.includes(slide.image.displayCollection)
        ) {
          release(slide.element);
          continue;
        }
        const decoded = await decode(slide.element);
        if (decoded === "failed") {
          release(slide.element);
          // Counted apart from failed loads, which every working download resets.
          if (++undecodable >= FAILURES_BEFORE_BACKOFF) backOffPending = true;
          continue;
        }
        if (cancelled) {
          release(slide.element);
          return;
        }
        undecodable = 0;
        slide.element.className = styles.image;
        slide.element.alt = slide.image.title;
        // Once decoded, swap in one frame with no blank one between. A slow one mustn't block the page.
        slide.element.decoding = decoded === "done" ? "sync" : "async";
        setDisplayed(slide);

        // Two timers per photo. A settings change ends the wait early to check the new interval.
        const shownAt = Date.now();
        let warmed = false;
        for (;;) {
          const remainingMs = shownAt + settingsRef.current.intervalMs - Date.now();
          if (cancelled || remainingMs <= 0) break;
          // Decode the next photo just ahead of time, so a slow decode doesn't delay it.
          if (!warmed && remainingMs <= DECODE_LEAD_MS) {
            warmed = true;
            if (!isHidden()) queue[0]?.element.decode().catch(() => {}); // a failure shows up in decode()
          }
          await new Promise<void>((resolve) => {
            const timeoutId = setTimeout(resolve, warmed ? remainingMs : remainingMs - DECODE_LEAD_MS);
            recheckIntervalRef.current = () => {
              clearTimeout(timeoutId);
              resolve();
            };
          });
        }
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      hasItem.open(); // wake any waiting loop so it observes `cancelled`
      hasSpace.open();
      becameVisible.open();
      recheckIntervalRef.current();
      for (const { element } of queue.splice(0)) release(element);
    };
  }, [hiddenKey]);

  return (
    <main
      className="slideshow"
      onContextMenu={(e) => {
        if (!settings.hideChromeUntilInteract) return;
        e.preventDefault();
        settingsRootRef.current?.reveal();
      }}
    >
      <div className="slideshow-frame">
        {displayed ? (
          <div className={styles.imageWrapper}>
            <Photo element={displayed.element} />
            {settings.showInfoPanel && (
              <div className={styles.text}>
                <InfoPanel image={displayed.image} />
              </div>
            )}
          </div>
        ) : (
          <LoadingOverlay />
        )}
      </div>
      <SettingsRoot ref={settingsRootRef} />
      {welcomeModal && createElement(welcomeModal, null)}
    </main>
  );
}
