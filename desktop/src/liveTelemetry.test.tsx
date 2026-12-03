// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { demoGateway } from "./demo";
import App from "./App";
import { gateway } from "./gateway";
import { OrbHudView } from "./OrbHudView";
import { PopoverView } from "./PopoverView";
import {
  useLiveSeries,
  useLiveTelemetry,
  useWidgetSummary,
} from "./liveTelemetry";
import type {
  LiveSpeedState,
  LiveTickPoint,
  PrivacyAndSearchSettings,
  SearchIndexStatus,
  TelemetrySnapshot,
} from "./types";

const native = vi.hoisted(() => ({
  handlers: new Map<string, (event: { payload: unknown }) => void>(),
  visible: vi.fn(async () => true),
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ isVisible: native.visible }),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (
    name: string,
    callback: (evt: { payload: unknown }) => void,
  ) => {
    native.handlers.set(name, callback);
    return () => {
      if (native.handlers.get(name) === callback) native.handlers.delete(name);
    };
  },
}));

const sample = (rate: number | null): LiveSpeedState => ({
  active: true,
  provider: "opencode",
  outputTokPerSec: rate,
  updatedAtMs: 123,
  speedProvenance: rate === null ? "unavailable" : "estimated",
  ttftProvenance: "unavailable",
  sseConnected: true,
  sseUrl: "",
  note: "",
});

const tick = (timestampMs: number, rate: number | null): LiveTickPoint => ({
  timestampMs,
  label: "12:00",
  tokPerSec: rate,
  generatingCount: 1,
  toolCount: 0,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { resolve, promise };
}

async function emit(name: string, payload: unknown) {
  await act(async () => {
    native.handlers.get(name)?.({ payload });
  });
}

beforeEach(() => {
  window.location.hash = "";
});
afterEach(() => {
  cleanup();
  native.handlers.clear();
  native.visible.mockReset().mockResolvedValue(true);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("a slow initial snapshot cannot overwrite a newer live event; resume reads current state", async () => {
  const first = deferred<LiveSpeedState>();
  const read = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValue(sample(8));
  const api = { ...demoGateway, getLiveState: read };
  const { result, unmount } = renderHook(() => useLiveTelemetry(api));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  await emit("prism://live-update", sample(7.5));
  await act(async () => first.resolve(sample(2)));
  expect(result.current?.outputTokPerSec).toBe(7.5);

  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(native.handlers.has("prism://live-update")).toBe(false);
  hidden.mockReturnValue(false);
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(result.current?.outputTokPerSec).toBe(8);
  unmount();
  expect(native.handlers.size).toBe(0);
});

test("a hidden native orb does no reads and shows a dash until an observed rate arrives", async () => {
  window.location.hash = "#orb";
  native.visible.mockResolvedValue(false);
  const read = vi
    .spyOn(gateway, "getLiveState")
    .mockResolvedValue(sample(null));
  const aggregate = vi.spyOn(gateway, "getTelemetry");
  render(<OrbHudView />);
  await waitFor(() => expect(native.visible).toHaveBeenCalled());
  expect(read).not.toHaveBeenCalled();
  await emit("prism://window-visible", true);
  expect(read).toHaveBeenCalledTimes(1);
  expect(screen.getByText("—")).toBeTruthy();
  await emit("prism://live-update", sample(0));
  expect(screen.getByText("≈0.0")).toBeTruthy();
  await emit("prism://live-update", sample(9.5));
  expect(screen.getByText("≈9.5")).toBeTruthy();
  await emit("prism://window-visible", false);
  await emit("prism://live-update", sample(77));
  expect(screen.getByText("≈9.5")).toBeTruthy();
  expect(aggregate).not.toHaveBeenCalled();
});

test("history restoration keeps concurrent ticks and rejects stale history after a privacy clear", async () => {
  const first = deferred<LiveTickPoint[]>();
  const second = deferred<LiveTickPoint[]>();
  const read = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  const api = { ...demoGateway, getLiveSeries: read };
  const { result } = renderHook(() => useLiveSeries(api));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  await emit("prism://live-tick", tick(2, null));
  await act(async () => first.resolve([tick(1, 8), tick(2, null)]));
  expect(result.current).toEqual([tick(1, 8), tick(2, null)]);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  hidden.mockReturnValue(false);
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await emit("prism://live-series-cleared", null);
  await act(async () => second.resolve([tick(1, 8)]));
  expect(result.current).toEqual([]);
});

test("widgets never start another summary while the previous read is pending or while hidden", async () => {
  vi.useFakeTimers();
  const read = vi.fn().mockResolvedValue(5);
  const first = deferred<number>();
  read.mockReturnValueOnce(first.promise);
  renderHook(() => useWidgetSummary(read));
  await act(async () => {
    vi.advanceTimersByTime(180_000);
  });
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => first.resolve(4));
  await act(async () => {
    vi.advanceTimersByTime(60_000);
  });
  expect(read).toHaveBeenCalledTimes(2);
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  await act(async () => {
    vi.advanceTimersByTime(180_000);
  });
  expect(read).toHaveBeenCalledTimes(2);
});

test("unknown speeds leave a gap between measured chart segments", async () => {
  const now = Date.now();
  vi.spyOn(gateway, "getTelemetry").mockImplementation(
    demoGateway.getTelemetry!,
  );
  vi.spyOn(gateway, "getUsageHistory").mockImplementation(
    demoGateway.getUsageHistory!,
  );
  vi.spyOn(gateway, "getLiveState").mockResolvedValue(sample(null));
  vi.spyOn(gateway, "getLiveSeries").mockResolvedValue([
    tick(now - 8_000, 2),
    tick(now - 6_000, 3),
    tick(now - 4_000, null),
    tick(now - 2_000, 5),
    tick(now, 0),
  ]);
  const { container } = render(<PopoverView />);
  await waitFor(() =>
    expect(container.querySelectorAll(".pop-chart-svg polyline")).toHaveLength(
      2,
    ),
  );
  expect(container.querySelector(".pop-big-speed strong")?.textContent).toBe(
    "—",
  );
});

test("cockpit shows live speed before a slow catalog scan without starting the management bridge", async () => {
  HTMLDialogElement.prototype.close = vi.fn();
  const aggregate = deferred<TelemetrySnapshot>();
  const read = vi.spyOn(demoGateway, "read");
  const api = {
    ...demoGateway,
    getLiveState: async () => sample(13.2),
    getTelemetry: () => aggregate.promise,
  };
  const { container } = render(<App gateway={api} initialPage="cockpit" />);
  await waitFor(() =>
    expect(container.querySelector(".hero-speed")?.textContent).toContain(
      "13.2",
    ),
  );
  expect(read).not.toHaveBeenCalled();
  await emit("prism://live-update", sample(21.4));
  const snapshot = await demoGateway.getTelemetry!();
  const title = snapshot.sessions[0].title;
  const titleRead = vi.fn(() => title);
  Object.defineProperty(snapshot.sessions[0], "title", { get: titleRead });
  await act(async () => aggregate.resolve(snapshot));
  expect(container.querySelector(".hero-speed")?.textContent).toContain("21.4");
  expect(titleRead).toHaveBeenCalled();
  titleRead.mockClear();
  await emit("prism://live-update", sample(32.1));
  expect(container.querySelector(".hero-speed")?.textContent).toContain("32.1");
  expect(container.querySelector(".live-mini-pill")?.textContent).toContain(
    "≈32.1",
  );
  expect(titleRead).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});

test("changing offline mode during a pending telemetry save preserves both choices", async () => {
  HTMLDialogElement.prototype.close = vi.fn();
  const first = deferred<SearchIndexStatus>();
  const status = await demoGateway.getSearchStatus!();
  const settings = {
    ...(await demoGateway.getPrivacySettings!()),
    telemetryEnabled: true,
    offlineMode: false,
  };
  const save = vi
    .fn(async (_settings: PrivacyAndSearchSettings) => status)
    .mockReturnValueOnce(first.promise);
  const api = {
    ...demoGateway,
    getPrivacySettings: async () => settings,
    savePrivacySettings: save,
  };
  render(<App gateway={api} initialPage="settings" />);
  const telemetry = screen.getByRole("checkbox", {
    name: "本地用量监控",
  }) as HTMLInputElement;
  const offline = screen.getByRole("checkbox", {
    name: "彻底离线模式",
  }) as HTMLInputElement;
  fireEvent.click(telemetry);
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  fireEvent.click(offline);
  expect(telemetry.checked).toBe(true);
  expect(offline.checked).toBe(false);
  await act(async () => first.resolve(status));
  expect(save).toHaveBeenLastCalledWith({
    ...settings,
    telemetryEnabled: false,
    offlineMode: true,
  });
  expect(telemetry.checked).toBe(false);
  expect(offline.checked).toBe(true);
});
