import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";

const freighter = vi.hoisted(() => ({
  isConnected: vi.fn(),
  isAllowed: vi.fn(),
  requestAccess: vi.fn(),
  getAddress: vi.fn(),
}));
vi.mock("@stellar/freighter-api", () => freighter);

import { useWalletConnection } from "./useWalletConnection.js";

const ADDRESS = "GBUYER7Q3XYZ";

describe("useWalletConnection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    freighter.isConnected.mockResolvedValue({ isConnected: true });
    freighter.isAllowed.mockResolvedValue({ isAllowed: true });
    freighter.requestAccess.mockResolvedValue({ address: ADDRESS });
    freighter.getAddress.mockResolvedValue({ address: ADDRESS });
  });

  it("starts disconnected when nothing is stored", () => {
    const { result } = renderHook(() => useWalletConnection());
    expect(result.current.status).toBe("disconnected");
  });

  it("connects through requestAccess and remembers the address", async () => {
    const { result } = renderHook(() => useWalletConnection());

    await act(() => result.current.connect());

    expect(freighter.requestAccess).toHaveBeenCalledTimes(1);
    expect(result.current).toMatchObject({ status: "connected", address: ADDRESS, error: null });
    expect(localStorage.getItem("synapsvault-wallet")).toBe(ADDRESS);
  });

  it("reports a missing extension instead of silently doing nothing", async () => {
    freighter.isConnected.mockResolvedValue({ isConnected: false });
    const { result } = renderHook(() => useWalletConnection());

    await act(() => result.current.connect());

    expect(result.current.status).toBe("error");
    expect(result.current.error).toMatch(/Freighter wallet not found/);
    expect(freighter.requestAccess).not.toHaveBeenCalled();
  });

  it("shows Freighter's own message when the user declines", async () => {
    freighter.requestAccess.mockResolvedValue({ address: "", error: { code: -4, message: "The user rejected this request." } });
    const { result } = renderHook(() => useWalletConnection());

    await act(() => result.current.connect());

    expect(result.current).toMatchObject({ status: "error", error: "The user rejected this request." });
  });

  it("restores a stored session silently when the site is still allowed", async () => {
    localStorage.setItem("synapsvault-wallet", ADDRESS);
    const { result } = renderHook(() => useWalletConnection());

    expect(result.current.status).toBe("restoring");
    await waitFor(() => expect(result.current.status).toBe("connected"));
    expect(result.current.address).toBe(ADDRESS);
    expect(freighter.requestAccess).not.toHaveBeenCalled();
  });

  it("drops a stored session the user has revoked in Freighter", async () => {
    localStorage.setItem("synapsvault-wallet", ADDRESS);
    freighter.isAllowed.mockResolvedValue({ isAllowed: false });
    const { result } = renderHook(() => useWalletConnection());

    await waitFor(() => expect(result.current.status).toBe("disconnected"));
    expect(localStorage.getItem("synapsvault-wallet")).toBeNull();
  });

  it("adopts an account switched while the tab was hidden once it becomes visible (#363)", async () => {
    const visibility = vi.spyOn(document, "visibilityState", "get");
    const { result } = renderHook(() => useWalletConnection());
    await act(() => result.current.connect());

    freighter.getAddress.mockResolvedValue({ address: "GSWITCHED" });
    visibility.mockReturnValue("hidden");
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(freighter.getAddress).not.toHaveBeenCalled();
    expect(result.current.address).toBe(ADDRESS);

    visibility.mockReturnValue("visible");
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    await waitFor(() => expect(result.current.address).toBe("GSWITCHED"));
    expect(localStorage.getItem("synapsvault-wallet")).toBe("GSWITCHED");
    visibility.mockRestore();
  });

  it("disconnect forgets the address", async () => {
    const { result } = renderHook(() => useWalletConnection());
    await act(() => result.current.connect());

    act(() => result.current.disconnect());

    expect(result.current).toMatchObject({ status: "disconnected", address: null });
    expect(localStorage.getItem("synapsvault-wallet")).toBeNull();
  });

  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => { resolve = r; });
    return { promise, resolve };
  }

  it("stays disconnected when a pending connect is approved late (#361)", async () => {
    const access = deferred<{ address: string }>();
    freighter.requestAccess.mockReturnValue(access.promise);
    const { result } = renderHook(() => useWalletConnection());
    let connecting!: Promise<string | null>;
    act(() => { connecting = result.current.connect(); });
    await waitFor(() => expect(freighter.requestAccess).toHaveBeenCalled());

    act(() => result.current.disconnect());
    await act(async () => access.resolve({ address: ADDRESS }));

    await expect(connecting).resolves.toBeNull();
    expect(result.current).toMatchObject({ status: "disconnected", address: null, error: null });
    expect(localStorage.getItem("synapsvault-wallet")).toBeNull();
  });

  it("stays disconnected when a pending restore responds late (#361)", async () => {
    localStorage.setItem("synapsvault-wallet", ADDRESS);
    const restored = deferred<{ address: string }>();
    freighter.getAddress.mockReturnValue(restored.promise);
    const { result } = renderHook(() => useWalletConnection());
    await waitFor(() => expect(freighter.getAddress).toHaveBeenCalled());

    act(() => result.current.disconnect());
    await act(async () => restored.resolve({ address: ADDRESS }));

    expect(result.current).toMatchObject({ status: "disconnected", address: null });
    expect(localStorage.getItem("synapsvault-wallet")).toBeNull();
  });

  it.each([
    ["reverse", [1, 0]],
    ["start", [0, 1]],
  ])("applies only the newest focus check when they resolve in %s order (#362)", async (_name, order) => {
    const { result } = renderHook(() => useWalletConnection());
    await act(() => result.current.connect());
    const checks = [deferred<{ address: string }>(), deferred<{ address: string }>()];
    freighter.getAddress.mockReturnValueOnce(checks[0].promise).mockReturnValueOnce(checks[1].promise);

    act(() => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(freighter.getAddress).toHaveBeenCalledTimes(1));
    act(() => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(freighter.getAddress).toHaveBeenCalledTimes(2));
    for (const i of order) await act(async () => checks[i].resolve({ address: ["GOLDER", "GNEWEST"][i] }));

    expect(result.current.address).toBe("GNEWEST");
    expect(localStorage.getItem("synapsvault-wallet")).toBe("GNEWEST");
  });

  it("clears the connection without a prompt when another tab disconnects (#364)", async () => {
    localStorage.setItem("synapsvault-wallet", ADDRESS);
    const { result } = renderHook(() => useWalletConnection());
    await waitFor(() => expect(result.current.status).toBe("connected"));

    // jsdom shares one window, so deliver the event the browser sends to other tabs.
    const notify = () => act(() => { window.dispatchEvent(new StorageEvent("storage", { key: "synapsvault-wallet" })); });
    localStorage.setItem("synapsvault-wallet", "GOTHERTAB");
    notify();
    expect(result.current.status).toBe("connected");

    localStorage.removeItem("synapsvault-wallet");
    notify();
    expect(result.current).toMatchObject({ status: "disconnected", address: null, error: null });
    expect(freighter.requestAccess).not.toHaveBeenCalled();
  });

  it("coalesces repeated connect calls into a single permission prompt", async () => {
    const { result } = renderHook(() => useWalletConnection());

    await act(async () => {
      const first = result.current.connect();
      const second = result.current.connect();
      await Promise.all([first, second]);
    });

    expect(freighter.requestAccess).toHaveBeenCalledTimes(1);
    expect(result.current).toMatchObject({ status: "connected", address: ADDRESS, error: null });
  });
});
