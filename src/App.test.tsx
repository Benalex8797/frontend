import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App.js";
import { fetchCatalog, fetchRegistryStatus, fetchResourceMeta } from "./api/resources.js";
import type { CatalogFilters } from "./api/resources.js";
import i18n, { loadLocale } from "./i18n/config.js";
import { clearSession, setSession } from "./lib/session.js";

vi.mock("./i18n/config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./i18n/config.js")>();
  return { ...actual, loadLocale: vi.fn(actual.loadLocale) };
});

vi.mock("./components/CreatorDashboard.js", () => ({ CreatorDashboard: () => <p>creator dashboard</p> }));
vi.mock("./components/AnalyticsDashboard.js", () => ({ AnalyticsDashboard: () => <p>analytics dashboard</p> }));
import { ApiError } from "./api/http.js";
import type { Resource } from "./components/ResourceCard.js";
import { CATALOG_CHANNEL } from "./hooks/useCatalogSync.js";
import { clearSession, setSession } from "./lib/session.js";

// Stand-ins that expose the callbacks App passes to the creator flows.
const creator = vi.hoisted(() => ({ confirmPrice: (_price: string) => {} }));
vi.mock("./components/CreatorDashboard.js", () => ({
  CreatorDashboard: ({ onEditPrice }: { onEditPrice: (r: Resource) => void }) => (
    <button onClick={() => onEditPrice({ id: "1", price: "5.00" } as Resource)}>edit price</button>
  ),
}));
vi.mock("./components/EditPriceModal.js", () => ({
  EditPriceModal: ({ onConfirmed }: { onConfirmed: (price: string) => void }) => (
    // Captures the callback when the update starts, like an in-flight submit does.
    <button onClick={() => { creator.confirmPrice = onConfirmed; }}>start update</button>
  ),
}));
vi.mock("./components/PublishModal.js", () => ({
  PublishModal: ({ onPublished }: { onPublished: () => void }) => <button onClick={onPublished}>finish publish</button>,
}));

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

describe("App failure recovery", () => {
  beforeEach(() => {
    vi.mocked(fetchRegistryStatus).mockResolvedValue({ resourceCount: 1 });
    vi.mocked(fetchCatalog).mockReset().mockResolvedValue([mockResource]);
  });

  afterEach(async () => {
    await act(async () => {
      clearSession();
      await i18n.changeLanguage("en");
    });
  });

  it("keeps the cards and offers a retry when a refresh of the same filters fails (#367)", async () => {
    render(<App />);
    await screen.findByText("Atlas of Stellar Networks");

    // A failed search has no results of its own, so it shows only the error.
    vi.mocked(fetchCatalog).mockRejectedValue(new Error("HTTP 500"));
    await userEvent.type(screen.getByLabelText("Search resources"), "z");
    expect(await screen.findByText("HTTP 500")).toBeInTheDocument();
    expect(screen.queryByText("Atlas of Stellar Networks")).not.toBeInTheDocument();

    // Back on the filters that loaded, the refresh fails but the cards stay.
    await userEvent.clear(screen.getByLabelText("Search resources"));
    const alert = await screen.findByText("Couldn't refresh the catalog.");
    expect(alert.parentElement).toHaveTextContent(/Showing the last loaded listings/);
    expect(screen.getByText("Atlas of Stellar Networks")).toBeInTheDocument();

    vi.mocked(fetchCatalog).mockResolvedValue([resource({ title: "Refreshed Atlas" })]);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Refreshed Atlas")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the current language when the locale fails to load and recovers on retry (#366)", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(loadLocale).mockRejectedValueOnce(new Error("chunk failed"));
    render(<App />);
    await act(() => i18n.changeLanguage("en"));

    await userEvent.click(screen.getByRole("button", { name: "Español" }));
    expect(await screen.findByText("Couldn't load that language. Please try again.")).toBeInTheDocument();
    expect(i18n.language).toBe("en");
    expect(document.documentElement.lang).toBe("en");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Resource Catalog");

    await userEvent.click(screen.getByRole("button", { name: "Español" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Catálogo de recursos" })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe("es");
    consoleError.mockRestore();
  });

  it.each([
    ["Dashboard", "creator dashboard", "Panel"],
    ["My Analytics", "analytics dashboard", "Mis Analíticas"],
  ])("offers a localized sign-in when the session expires on %s (#365)", async (label, content, labelEs) => {
    const session = () => ({ token: "token", expiresAt: Date.now() + 60_000 });
    setSession(session());
    render(<App />);
    await userEvent.click(screen.getByRole("button", { name: label }));
    expect(await screen.findByText(content)).toBeInTheDocument();

    // Same path the expiry timer takes.
    act(() => clearSession());
    expect(screen.queryByText(content)).not.toBeInTheDocument();
    expect(screen.getByText("Your session has expired")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
    expect(screen.getByRole("button", { name: label })).toHaveAttribute("aria-current", "page");

    await userEvent.click(screen.getByRole("button", { name: "Español" }));
    expect(await screen.findByText("Su sesión ha caducado")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Iniciar sesión" })).toBeEnabled();
    expect(screen.getByRole("button", { name: labelEs })).toHaveAttribute("aria-current", "page");

    // Signing in again resumes the same page.
    act(() => setSession(session()));
    expect(await screen.findByText(content)).toBeInTheDocument();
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
describe("App across tabs and refreshes", () => {
  let otherTab: BroadcastChannel;

  beforeEach(() => {
    otherTab = new BroadcastChannel(CATALOG_CHANNEL);
    vi.mocked(fetchRegistryStatus).mockResolvedValue({ resourceCount: 1 });
    vi.mocked(fetchCatalog).mockReset().mockResolvedValue([mockResource]);
    vi.mocked(fetchResourceMeta).mockResolvedValue({ ...mockResource, publisherWallet: "GABC", createdAt: "2026-01-01T00:00:00Z" });
  });
  afterEach(() => {
    otherTab.close();
    act(() => clearSession());
  });

  it("shows a confirmed edit when a refresh overlaps the update (#375)", async () => {
    const user = userEvent.setup();
    const borealis = (price: string) => resource({ id: "2", title: "Borealis", price });
    const card = (name: string) => screen.findByRole("article", { name });
    setSession({ token: "token", expiresAt: Date.now() + 60_000 });
    vi.mocked(fetchCatalog).mockResolvedValue([mockResource, borealis("1.00")]);
    render(<App />);
    await card("Borealis");

    await user.click(screen.getByRole("button", { name: "Dashboard" }));
    await user.click(await screen.findByRole("button", { name: "edit price" }));
    await user.click(await screen.findByRole("button", { name: "start update" }));

    // One refresh completes while the update is in flight...
    vi.mocked(fetchCatalog).mockResolvedValueOnce([mockResource, borealis("2.00")]);
    otherTab.postMessage("published");
    await waitFor(() => expect(fetchCatalog).toHaveBeenCalledTimes(2));
    // ...and another is requested before, but answered after, the confirmation.
    let settle!: (rows: unknown[]) => void;
    vi.mocked(fetchCatalog).mockReturnValueOnce(new Promise((resolve) => { settle = resolve; }));
    otherTab.postMessage("published");
    await waitFor(() => expect(settle).toBeDefined());
    await act(async () => creator.confirmPrice("9.00"));
    await user.click(screen.getByRole("button", { name: "Catalog" }));
    expect(await card("Atlas of Stellar Networks")).toHaveTextContent("9.00 USDC");
    expect(await card("Borealis")).toHaveTextContent("2.00 USDC");

    await act(async () => settle([mockResource, borealis("3.00")]));
    expect(await card("Atlas of Stellar Networks")).toHaveTextContent("9.00 USDC");
    expect(await card("Borealis")).toHaveTextContent("3.00 USDC");

    // A refresh requested after the confirmation is authoritative again.
    await new Promise((resolve) => setTimeout(resolve, 5));
    vi.mocked(fetchCatalog).mockResolvedValueOnce([resource({ price: "12.00" }), borealis("3.00")]);
    otherTab.postMessage("published");
    await waitFor(async () => expect(await card("Atlas of Stellar Networks")).toHaveTextContent("12.00 USDC"));
  });

  it("announces a publish to other tabs (#374)", async () => {
    const received = vi.fn();
    otherTab.onmessage = (event: MessageEvent) => received(event.data);
    setSession({ token: "token", expiresAt: Date.now() + 60_000 });
    render(<App />);
    await userEvent.click(screen.getByRole("button", { name: "Publish" }));
    await userEvent.click(await screen.findByRole("button", { name: "finish publish" }));
    await waitFor(() => expect(received).toHaveBeenCalledExactlyOnceWith("published"));
  });

  it("receives another tab's listing while keeping its filters (#374)", async () => {
    render(<App />);
    const search = await screen.findByLabelText("Search resources");
    await userEvent.type(search, "atlas");
    await waitFor(() => expect(fetchCatalog).toHaveBeenLastCalledWith(expect.objectContaining({ search: "atlas" }), expect.anything()));

    vi.mocked(fetchCatalog).mockClear().mockResolvedValue([mockResource, resource({ id: "2", title: "New Atlas" })]);
    otherTab.postMessage("published");
    expect(await screen.findByText("New Atlas")).toBeInTheDocument();
    expect(fetchCatalog).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ search: "atlas" }), expect.anything());
    expect(search).toHaveValue("atlas");
  });

  it("focuses the search field when the dialog's card was removed by a refresh (#373)", async () => {
    render(<App />);
    const trigger = await screen.findByRole("button", { name: /open preview/i });
    await userEvent.click(trigger);
    await screen.findByRole("dialog");

    vi.mocked(fetchCatalog).mockResolvedValue([resource({ id: "2", title: "Borealis" })]);
    otherTab.postMessage("published");
    await waitFor(() => expect(trigger).not.toBeInTheDocument());

    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Search resources")).toHaveFocus();
  });

  it("returns focus to a card that is still there (#373)", async () => {
    render(<App />);
    const trigger = await screen.findByRole("button", { name: /open preview/i });
    await userEvent.click(trigger);
    await screen.findByRole("dialog");
    await userEvent.keyboard("{Escape}");
    expect(trigger).toHaveFocus();
  });
});

describe("App navigation announcements (#372)", () => {
  beforeEach(() => {
    vi.mocked(fetchRegistryStatus).mockResolvedValue({ resourceCount: 1 });
    vi.mocked(fetchCatalog).mockReset().mockResolvedValue([mockResource]);
  });

  const expectActive = (item: string, section: string) => {
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    const current = within(nav).getAllByRole("button").filter((b) => b.getAttribute("aria-current") === "page");
    expect(current).toEqual([within(nav).getByRole("button", { name: item })]);
    expect(screen.getByText(`Current section: ${section}`)).toHaveAttribute("aria-live", "polite");
  };

  it("announces the active section on desktop for pointer, keyboard and shortcut", async () => {
    render(<App />);
    expectActive("Catalog", "Resource Catalog");
    await userEvent.click(screen.getByRole("button", { name: "Purchases" }));
    expectActive("Purchases", "My Purchases");
    screen.getByRole("button", { name: "Agent" }).focus();
    await userEvent.keyboard("{Enter}");
    expectActive("Agent", "AI Agent");
    expect(screen.getByRole("button", { name: "Agent" })).toHaveFocus();
    await userEvent.keyboard("1");
    expectActive("Catalog", "Resource Catalog");
  });

  it.each(["pointer", "keyboard"])("announces it from the mobile menu and returns focus to the toggle (%s)", async (how) => {
    render(<App />);
    const toggle = screen.getByRole("button", { name: "Toggle menu" });
    await userEvent.click(toggle);
    const item = screen.getByRole("button", { name: "Purchases" });
    if (how === "pointer") await userEvent.click(item);
    else {
      item.focus();
      await userEvent.keyboard("{Enter}");
    }
    expectActive("Purchases", "My Purchases");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveFocus();
  });
});
