import { createContext, useEffect, useState, type ReactNode } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { demoGateway } from "./demo";
import type { Gateway, LiveSpeedState, LiveTickPoint } from "./types";

// A Tauri listener can finish registering after React has unmounted its view.
export function onNativeEvent<T>(
  name: string,
  receive: (payload: T) => void,
  onReady?: () => void,
  enabled = true,
) {
  let active = true;
  let off: (() => void) | undefined;
  if (enabled && isTauri()) {
    void listen<T>(name, (event) => {
      if (active) receive(event.payload);
    })
      .then((unsubscribe) => {
        if (!active) return unsubscribe();
        off = unsubscribe;
        onReady?.();
      })
      .catch(() => {
        if (active) onReady?.();
      });
  } else {
    onReady?.();
  }
  return () => {
    active = false;
    off?.();
  };
}

const visibilityListeners = new Set<() => void>();
let nativeShown = true;
let stopWatching: (() => void) | undefined;

function startWatchingVisibility() {
  let active = true;
  let revision = 0;
  const notify = () => visibilityListeners.forEach((fn) => fn());
  document.addEventListener("visibilitychange", notify);
  const native = isTauri();
  nativeShown = !native;
  const off = native
    ? onNativeEvent<boolean>(
        "prism://window-visible",
        (shown) => {
          revision++;
          nativeShown = shown;
          notify();
        },
        () => {
          const beforeRead = revision;
          void getCurrentWindow()
            .isVisible()
            .catch(() => true)
            .then((shown) => {
              if (active && beforeRead === revision) {
                nativeShown = shown;
                notify();
              }
            });
        },
      )
    : undefined;
  return () => {
    active = false;
    document.removeEventListener("visibilitychange", notify);
    off?.();
  };
}

export function whileVisible(start: () => () => void) {
  let stop: (() => void) | undefined;
  function visibilityChanged() {
    if (document.hidden || !nativeShown) {
      stop?.();
      stop = undefined;
    } else if (!stop) {
      stop = start();
    }
  }
  if (!visibilityListeners.size) stopWatching = startWatchingVisibility();
  visibilityListeners.add(visibilityChanged);
  visibilityChanged();
  return () => {
    visibilityListeners.delete(visibilityChanged);
    stop?.();
    if (!visibilityListeners.size) stopWatching?.();
  };
}

export function readGlassSliders(): { alpha: number; rim: number } {
  try {
    const a = Number(localStorage.getItem("prism.glassAlpha"));
    const r = Number(localStorage.getItem("prism.glassRim"));
    return {
      alpha: Number.isFinite(a) && a >= 40 && a <= 160 ? a : 100,
      rim: Number.isFinite(r) && r >= 40 && r <= 160 ? r : 100,
    };
  } catch {
    return { alpha: 100, rim: 100 };
  }
}

/** Updates only CSS custom properties — never triggers OS Acrylic clear/rebuild while dragging. */
export function applyGlassSliders(alpha: number, rim: number, persist = false) {
  const root = document.documentElement;
  const clampedAlpha = Math.max(40, Math.min(160, Math.round(alpha)));
  const clampedRim = Math.max(40, Math.min(160, Math.round(rim)));
  root.style.setProperty("--glass-alpha-scale", String(clampedAlpha / 100));
  root.style.setProperty("--glass-rim-scale", String(clampedRim / 100));
  if (persist) {
    try {
      localStorage.setItem("prism.glassAlpha", String(clampedAlpha));
      localStorage.setItem("prism.glassRim", String(clampedRim));
    } catch {
      /* Ignore storage failure. */
    }
  }
}

export function useWidgetAppearance(mode: "hud-mode" | "popover-mode") {
  useEffect(() => {
    const root = document.documentElement;
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    const apply = () => {
      const theme = localStorage.getItem("prism.theme") || "system";
      root.dataset.theme =
        theme === "dark" || (theme === "system" && media?.matches)
          ? "dark"
          : "light";
      root.dataset.glass = localStorage.getItem("prism.glass") || "liquid";
      const { alpha, rim } = readGlassSliders();
      applyGlassSliders(alpha, rim, false);
    };
    root.classList.add(mode);
    if (isTauri()) root.classList.add("native-glass");
    apply();
    media?.addEventListener("change", apply);
    const onStorage = (e: StorageEvent) => {
      if (e.key === "prism.glassAlpha" || e.key === "prism.glassRim") apply();
    };
    window.addEventListener("storage", onStorage);
    const off = onNativeEvent("prism://appearance-changed", apply);
    return () => {
      off();
      window.removeEventListener("storage", onStorage);
      media?.removeEventListener("change", apply);
      root.classList.remove(mode, "native-glass");
    };
  }, [mode]);
}

// Summary/history reads can walk large catalogs. Only run one at a time, and
// schedule the next read after completion while the widget is on screen.
export function useWidgetSummary<T>(read: (() => Promise<T>) | undefined) {
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => {
    if (!read) return;
    return whileVisible(() => {
      let active = true;
      let revision = 0;
      let timer: ReturnType<typeof setTimeout>;
      setValue(null);
      const readResource = read;
      const off = onNativeEvent("prism://live-series-cleared", () => {
        revision++;
        setValue(null);
      });
      async function refresh() {
        const beforeRead = revision;
        try {
          const result = await readResource();
          if (active && beforeRead === revision) setValue(result);
        } catch {
          // Keep the last summary while the data source recovers.
        } finally {
          if (active) timer = setTimeout(refresh, 60_000);
        }
      }
      void refresh();
      return () => {
        active = false;
        off();
        clearTimeout(timer);
      };
    });
  }, [read]);
  return value;
}

export function useLiveTelemetry(api: Gateway) {
  const [sample, setSample] = useState<{
    api: Gateway;
    live: LiveSpeedState;
  } | null>(null);
  useEffect(() => {
    return whileVisible(() => {
      let active = true;
      let revision = 0;
      setSample(null);
      const off = onNativeEvent<LiveSpeedState>(
        "prism://live-update",
        (live) => {
          revision++;
          setSample({ api, live });
        },
        () => {
          const initialRevision = revision;
          void api
            .getLiveState?.()
            .then((live) => {
              if (active && revision === initialRevision)
                setSample({ api, live });
            })
            .catch(() => {});
        },
        api !== demoGateway,
      );
      return () => {
        active = false;
        off();
      };
    });
  }, [api]);
  return sample?.api === api ? sample.live : null;
}

export const CurrentLive = createContext<LiveSpeedState | null>(null);

// Only the cockpit hero and title bar consume this context. A token update
// should never render the session list, history, or an open transcript.
export function LiveProvider({
  api,
  children,
}: {
  api: Gateway;
  children: ReactNode;
}) {
  return (
    <CurrentLive.Provider value={useLiveTelemetry(api)}>
      {children}
    </CurrentLive.Provider>
  );
}

export function measuredRate(live?: LiveSpeedState | null) {
  const rate = live?.outputTokPerSec;
  return live?.active &&
    live.speedProvenance !== "unavailable" &&
    typeof rate === "number" &&
    Number.isFinite(rate) &&
    rate >= 0
    ? rate
    : null;
}

export function formatLiveRate(live?: LiveSpeedState | null) {
  const rate = measuredRate(live);
  if (rate === null) return null;
  return (live?.speedProvenance === "estimated" ? "≈" : "") + rate.toFixed(1);
}

export function useLiveSeries(api: Gateway) {
  const [series, setSeries] = useState<LiveTickPoint[]>([]);
  useEffect(
    () =>
      whileVisible(() => {
        let active = true;
        let cleared = false;
        let pending: LiveTickPoint[] | null = [];
        setSeries([]);
        const offClear = onNativeEvent("prism://live-series-cleared", () => {
          cleared = true;
          pending = null;
          setSeries([]);
        });
        const off = onNativeEvent<LiveTickPoint>(
          "prism://live-tick",
          (point) => {
            if (pending) pending = [...pending.slice(-159), point];
            setSeries((old) => [...old.slice(-159), point]);
          },
          () => {
            void api
              .getLiveSeries?.()
              .then((history) => {
                if (!active || cleared) return;
                const last = history.at(-1)?.timestampMs ?? 0;
                const newPoints =
                  pending?.filter((p) => p.timestampMs > last) ?? [];
                setSeries([...history, ...newPoints].slice(-160));
              })
              .catch(() => {})
              .finally(() => {
                pending = null;
              });
          },
        );
        return () => {
          active = false;
          off();
          offClear();
        };
      }),
    [api],
  );
  return series;
}
