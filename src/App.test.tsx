import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App.js";
import { fetchCatalog, fetchRegistryStatus, fetchResourceMeta } from "./api/resources.js";
import type { CatalogFilters } from "./api/resources.js";
import { ApiError } from "./api/http.js";

vi.mock("./hooks/useBuyResource.js", () => ({ useBuyResource: () => ({ status: "idle", result: null, error: null, errorCode: null, buy: vi.fn(), reset: vi.fn() }) }));

vi.mock("./lib/pwa.js", () => ({ registerAppServiceWorker: () => () => {} }));

vi.mock("@stellar/freighter-api", () => ({
  isConnected: vi.fn().mockResolvedValue({ isConnected: false }),
  isAllowed: vi.fn().mockResolvedValue({ isAllowed: false }),
  requestAccess: vi.fn(),
  getAddress: vi.fn(),
}));

vi.mock("./api/resources.js", () => ({
  fetchCatalog: vi.fn(),
  fetchResourceMeta: vi.fn(),
  fetchMyResources: vi.fn(),
  fetchRegistryStatus: vi.fn(),
}));

function resource(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "1",
    title: "Atlas of Stellar Networks",
    price: "5.00",
    resourceType: "file",
    walletAddress: "GABC",
    verificationStatus: "verified",
    onchainStatus: "registered",
    listed: true,
    accessUrl: "https://example.com/resource/1",
    ...overrides,
  };
}

const mockResource = resource();

describe("App catalog empty states", () => {
  beforeEach(() => {
    vi.mocked(fetchRegistryStatus).mockResolvedValue({ resourceCount: 0 });
  });

  it("gates creator features on the authenticated session, not a build-time key", async () => {
    vi.mocked(fetchCatalog).mockResolvedValue([]);

    render(<App />);

    // No VITE_API_KEY is stubbed anywhere in these tests; creator affordances
    // must be driven purely by the authenticated session.
    expect(import.meta.env.VITE_API_KEY).toBeUndefined();
    expect(screen.queryByRole("link", { name: /Publish a resource/ })).not.toBeInTheDocument();
  });

  it("shows the catalog-is-empty state when no resources are returned", async () => {
    vi.mocked(fetchCatalog).mockResolvedValue([]);

    render(<App />);

    expect(await screen.findByText("The catalog is empty")).toBeInTheDocument();
    expect(screen.getByText(/No resources have been published yet/)).toBeInTheDocument();
    const cta = screen.getByRole("link", { name: /Publish a resource/ });
    expect(cta).toHaveAttribute("href", "https://docs.synapsvault.app/publishing");
  });

  it("shows the no-matches state when filters exclude every resource", async () => {
    vi.mocked(fetchCatalog).mockImplementation(async (filters?: CatalogFilters) => {
      if (filters?.search) return [];
      return [mockResource];
    });

    render(<App />);

    const search = await screen.findByLabelText("Search resources");
    await userEvent.type(search, "nonexistent-title");

    expect(await screen.findByText(/No resources match your filters\./)).toBeInTheDocument();
    expect(screen.queryByText("The catalog is empty")).not.toBeInTheDocument();
  });

  it("clearing filters from the no-matches state restores the resource list", async () => {
    vi.mocked(fetchCatalog).mockImplementation(async (filters?: CatalogFilters) => {
      if (filters?.search) return [];
      return [mockResource];
    });

    render(<App />);

    const search = await screen.findByLabelText("Search resources");
    await userEvent.type(search, "nonexistent-title");
    const emptyState = await screen.findByText(/No resources match your filters\./);

    await userEvent.click(
      within(emptyState.parentElement!).getByRole("button", { name: "Clear filters" }),
    );

    await waitFor(() => {
      expect(screen.queryByText(/No resources match your filters\./)).not.toBeInTheDocument();
    });
    expect(await screen.findByText("Atlas of Stellar Networks")).toBeInTheDocument();
  });

  it("opens the in-browser x402 purchase modal from the Buy button (#168, #219)", async () => {
    vi.mocked(fetchCatalog).mockResolvedValue([mockResource]);

    render(<App />);

    const buyButton = await screen.findByRole("button", { name: "Buy" });
    await userEvent.click(buyButton);

    // The Buy button opens the real x402 BuyModal (issue #219), which supersedes
    // the earlier confirm-only stub.
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Buy resource" })).toBeInTheDocument();
    expect(within(dialog).getByText("Atlas of Stellar Networks")).toBeInTheDocument();
    expect(within(dialog).getByText("5.00 USDC")).toBeInTheDocument();
  });

  it("shows why the wallet can't connect instead of doing nothing", async () => {
    vi.mocked(fetchCatalog).mockResolvedValue([]);

    render(<App />);
    await userEvent.click(screen.getByRole("button", { name: "Connect wallet" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/Freighter wallet not found/);
    expect(screen.getByRole("link", { name: /Install Freighter/ })).toHaveAttribute("href", "https://freighter.app");
  });
});

describe("App copy confirmation toast timing (#298)", () => {
  const TOAST_DURATION = 2500;
  let clipboard: PropertyDescriptor | undefined;

  beforeEach(() => {
    clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn().mockResolvedValue(undefined) } });
    vi.mocked(fetchResourceMeta).mockResolvedValue({ ...mockResource, description: "Example", publisherName: "Alice", publisherWallet: "GABC", onchainTxHash: null, createdAt: "2026-01-01T00:00:00Z" });
    vi.mocked(fetchRegistryStatus).mockResolvedValue({ resourceCount: 1 });
    vi.mocked(fetchCatalog).mockResolvedValue([mockResource]);
  });

  afterEach(() => {
    vi.useRealTimers();
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  });

  async function copyResourceUrl() {
    const copyButton = screen.getByRole("button", { name: /copy access url/i });
    await act(async () => {
      copyButton.click();
    });
    return copyButton;
  }

  it("restarts the dismissal window for consecutive copies with identical text", async () => {
    render(<App />);
    const preview = await screen.findByRole("button", { name: /open preview/i });
    await act(async () => { preview.click(); });
    await screen.findByRole("button", { name: /copy access url/i });
    vi.useFakeTimers();

    await copyResourceUrl();
    const firstToast = screen.getByRole("status");
    expect(firstToast).toHaveTextContent(/copied/i);

    // Advance most of the way through the first toast's window.
    await act(async () => {
      vi.advanceTimersByTime(TOAST_DURATION - 500);
    });
    expect(screen.getByRole("status")).toBeInTheDocument();

    // Second copy with identical confirmation text.
    await copyResourceUrl();
    expect(screen.getByRole("status")).toHaveTextContent(/copied/i);

    // The original deadline passes; the second toast must still be visible.
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByRole("status")).toBeInTheDocument();

    // Only after the full window from the second copy does it dismiss.
    await act(async () => {
      vi.advanceTimersByTime(TOAST_DURATION - 1000);
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("keeps the timer stable across unrelated parent re-renders", async () => {
    const { rerender } = render(<App />);
    const preview = await screen.findByRole("button", { name: /open preview/i });
    await act(async () => { preview.click(); });
    await screen.findByRole("button", { name: /copy access url/i });
    vi.useFakeTimers();

    await copyResourceUrl();
    expect(screen.getByRole("status")).toHaveTextContent(/copied/i);

    await act(async () => {
      vi.advanceTimersByTime(TOAST_DURATION / 2);
    });

    // Unrelated parent re-render must not restart the dismissal window.
    await act(async () => {
      rerender(<App />);
    });

    await act(async () => {
      vi.advanceTimersByTime(TOAST_DURATION / 2);
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("pauses the dismissal window while focus is inside the toast", async () => {
    render(<App />);
    const preview = await screen.findByRole("button", { name: /open preview/i });
    await act(async () => { preview.click(); });
    await screen.findByRole("button", { name: /copy access url/i });
    vi.useFakeTimers();

    await copyResourceUrl();
    expect(screen.getByRole("status")).toHaveTextContent(/copied/i);

    await act(async () => {
      screen.getByRole("button", { name: /dismiss/i }).focus();
    });

    await act(async () => {
      vi.advanceTimersByTime(TOAST_DURATION * 2);
    });
    expect(screen.getByRole("status")).toBeInTheDocument();

    await act(async () => {
      screen.getByRole("button", { name: /copy access url/i }).focus();
    });

    await act(async () => {
      vi.advanceTimersByTime(TOAST_DURATION);
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});

describe("App catalog counts (#369)", () => {
  it("labels the previous count until the filtered response settles", async () => {
    vi.mocked(fetchRegistryStatus).mockResolvedValue({ resourceCount: 2 });
    let settle!: (rows: unknown[]) => void;
    vi.mocked(fetchCatalog).mockReset().mockImplementation((filters?: CatalogFilters) =>
      filters?.search
        ? new Promise((resolve) => { settle = resolve; })
        : Promise.resolve([mockResource, resource({ id: "2", title: "Borealis" })]));
    const { container } = render(<App />);
    await screen.findByText("Borealis");
    const count = container.querySelector(".synapse-search__count");
    expect(count).toHaveTextContent(/^2 resources$/);

    await userEvent.type(screen.getByLabelText("Search resources"), "a");
    expect(count).toHaveTextContent(/^Updating… previous results: 2 resources$/);
    await waitFor(() => expect(settle).toBeDefined());
    expect(count).toHaveTextContent(/^Updating… previous results: 2 resources$/);

    await act(async () => settle([mockResource]));
    expect(count).toHaveTextContent(/^1 of 2 resources$/);

    // A failed query has no count of its own.
    vi.mocked(fetchCatalog).mockRejectedValue(new Error("HTTP 500"));
    await userEvent.type(screen.getByLabelText("Search resources"), "b");
    await screen.findByText("HTTP 500");
    expect(count).toBeEmptyDOMElement();
  });
});

describe("App shareable preview links (#368)", () => {
  const meta = { ...mockResource, id: "a/b 1", title: "Shared Atlas", publisherWallet: "GSELLER", createdAt: "2026-01-01T00:00:00Z" };

  beforeEach(() => {
    vi.mocked(fetchRegistryStatus).mockResolvedValue({ resourceCount: 1 });
    vi.mocked(fetchCatalog).mockReset().mockResolvedValue([resource({ id: meta.id })]);
    vi.mocked(fetchResourceMeta).mockReset().mockResolvedValue(meta);
  });
  afterEach(() => window.history.replaceState(null, "", "/"));

  it("opens a copied link in a fresh session and keeps catalog navigation on close", async () => {
    const user = userEvent.setup();
    const first = render(<App />);
    await user.type(await screen.findByLabelText("Search resources"), "atlas");
    const historyLength = window.history.length;
    await user.click(await screen.findByRole("button", { name: /open preview/i }));
    await user.click(await screen.findByRole("button", { name: "Copy link" }));
    expect(await screen.findByText("Preview link copied to clipboard")).toBeInTheDocument();
    const link = await navigator.clipboard.readText();
    expect(window.location.href).toBe(link);

    await user.click(screen.getAllByRole("button", { name: "Close preview" })[0]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(window.location.search).toBe("");
    expect(window.history.length).toBe(historyLength);
    expect(screen.getByLabelText("Search resources")).toHaveValue("atlas");
    first.unmount();

    // Fresh session: the listing isn't in the loaded catalog.
    vi.mocked(fetchCatalog).mockResolvedValue([]);
    window.history.replaceState(null, "", link);
    render(<App />);
    expect(await screen.findByText("Shared Atlas")).toBeInTheDocument();
    expect(fetchResourceMeta).toHaveBeenLastCalledWith(meta.id, expect.anything());
    await user.click(screen.getByRole("button", { name: "Buy 5.00 USDC" }));
    expect(await screen.findByRole("heading", { name: "Buy resource" })).toBeInTheDocument();
    expect(window.location.search).toBe("");
  });

  it("explains a removed listing and returns to the catalog", async () => {
    vi.mocked(fetchResourceMeta).mockRejectedValue(new ApiError("Not found", "http", 404));
    window.history.replaceState(null, "", "/?preview=gone");
    render(<App />);
    expect(await screen.findByText("This listing is no longer available")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Browse the catalog" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(window.location.search).toBe("");
    expect(await screen.findByText("Atlas of Stellar Networks")).toBeInTheDocument();
  });
});
