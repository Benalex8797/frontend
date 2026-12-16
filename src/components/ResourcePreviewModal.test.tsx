import React from "react";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ResourcePreviewModal } from "./ResourcePreviewModal.js";
import { fetchResourceMeta } from "../api/resources.js";
import { ApiError } from "../api/http.js";

vi.mock("../api/resources.js", () => ({
  fetchResourceMeta: vi.fn(),
}));

const mockResourceMeta = {
  id: "res-1",
  title: "Test Resource",
  description: "A very nice description",
  price: "10.00",
  resourceType: "file",
  verificationStatus: "verified",
  onchainStatus: "registered",
  onchainTxHash: "0x123abc",
  accessUrl: "https://paywall.example.com/access/res-1",
  publisherName: "Alice",
  publisherWallet: "GBALICE...",
  createdAt: "2026-01-01T00:00:00Z",
};

describe("ResourcePreviewModal", () => {
  const mockOnClose = vi.fn();
  const mockOnCopyUrl = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows loading state before resolving, then renders metadata", async () => {
    let resolvePromise: (val: Awaited<ReturnType<typeof fetchResourceMeta>>) => void;
    const fetchPromise = new Promise<Awaited<ReturnType<typeof fetchResourceMeta>>>((resolve) => {
      resolvePromise = resolve;
    });
    vi.mocked(fetchResourceMeta).mockReturnValue(fetchPromise);

    render(
      <ResourcePreviewModal resourceId="res-1" onClose={mockOnClose} onCopyUrl={mockOnCopyUrl} />,
    );

    // Assert loading state
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(screen.getByText("Loading preview…")).toBeInTheDocument();

    // Resolve the promise
    resolvePromise!(mockResourceMeta);

    // Await success state
    await waitFor(() => {
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
    });

    // Check metadata
    expect(screen.getByRole("heading", { name: "Resource Preview" })).toBeInTheDocument();
    expect(screen.getByText("Test Resource")).toBeInTheDocument();
    expect(screen.getByText("by Alice")).toBeInTheDocument();
    expect(screen.getByText("A very nice description")).toBeInTheDocument();
    expect(screen.getByText("10.00 USDC")).toBeInTheDocument();
    expect(screen.getByText("file")).toBeInTheDocument();
    expect(screen.getByText("verified")).toBeInTheDocument();
    expect(screen.getByText("registered")).toBeInTheDocument();
  });

  it("shows error state on reject and retries on click", async () => {
    vi.mocked(fetchResourceMeta)
      .mockRejectedValueOnce(new Error("Network Error"))
      .mockResolvedValueOnce(mockResourceMeta);

    const user = userEvent.setup();
    render(
      <ResourcePreviewModal resourceId="res-1" onClose={mockOnClose} onCopyUrl={mockOnCopyUrl} />,
    );

    await waitFor(() => {
      expect(screen.getByRole("alert")).toBeInTheDocument();
    });
    expect(screen.getByText("Network Error")).toBeInTheDocument();

    // Click retry
    const retryBtn = screen.getByRole("button", { name: /try again/i });
    await user.click(retryBtn);

    // Verify it fetches again and succeeds
    await waitFor(() => {
      expect(fetchResourceMeta).toHaveBeenCalledTimes(2);
      expect(screen.getByText("Test Resource")).toBeInTheDocument();
    });
  });

  it("does not fetch accessUrl automatically and only triggers copy on click", async () => {
    vi.mocked(fetchResourceMeta).mockResolvedValue(mockResourceMeta);
    const user = userEvent.setup();

    render(
      <ResourcePreviewModal resourceId="res-1" onClose={mockOnClose} onCopyUrl={mockOnCopyUrl} />,
    );

    await waitFor(() => {
      expect(screen.getByText("Test Resource")).toBeInTheDocument();
    });

    // Assert fetchResourceMeta is the only API call
    expect(fetchResourceMeta).toHaveBeenCalledTimes(1);

    // Click the copy button
    const copyBtn = screen.getByRole("button", { name: /copy access url/i });
    await user.click(copyBtn);

    // Assert action was fired with correct URL
    expect(mockOnCopyUrl).toHaveBeenCalledWith("https://paywall.example.com/access/res-1");
    expect(mockOnCopyUrl).toHaveBeenCalledTimes(1);
  });

  it("supports accessibility and keyboard interactions", async () => {
    vi.mocked(fetchResourceMeta).mockResolvedValue(mockResourceMeta);
    const user = userEvent.setup();

    // We need a trigger button to test focus restore
    const Trigger = () => {
      const [open, setOpen] = React.useState(false);
      return (
        <div>
          <button onClick={() => setOpen(true)}>Open Modal</button>
          {open && (
            <ResourcePreviewModal
              resourceId="res-1"
              onClose={() => setOpen(false)}
              onCopyUrl={mockOnCopyUrl}
            />
          )}
        </div>
      );
    };

    render(<Trigger />);

    const triggerBtn = screen.getByRole("button", { name: /open modal/i });
    triggerBtn.focus();
    await user.click(triggerBtn);

    // Check dialog role and aria-modal
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");

    await waitFor(() => {
      expect(screen.getByText("Test Resource")).toBeInTheDocument();
    });

    // Check Escape closes modal
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // Re-open
    await user.click(triggerBtn);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    // Check Backdrop click closes modal
    // The backdrop is the parent of the dialog
    const dialogContainer = screen.getByRole("dialog").parentElement!;
    await user.click(dialogContainer);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // Re-open
    await user.click(triggerBtn);
    const newDialog = screen.getByRole("dialog");

    // Click inside should not close
    await user.click(newDialog);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    // Close button works
    const closeBtn = screen.getAllByRole("button", { name: "Close preview" })[0];
    await user.click(closeBtn);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // Focus restored to trigger element
    expect(document.activeElement).toBe(triggerBtn);
  });

  it("shows the content integrity anchor when a content hash is present", async () => {
    const hash = "a".repeat(64);
    vi.mocked(fetchResourceMeta).mockResolvedValue({ ...mockResourceMeta, contentHash: hash });

    render(
      <ResourcePreviewModal resourceId="res-1" onClose={mockOnClose} onCopyUrl={mockOnCopyUrl} />,
    );

    await waitFor(() => {
      expect(screen.getByText("Content integrity")).toBeInTheDocument();
    });
    expect(screen.getByText(hash)).toBeInTheDocument();
    expect(
      screen.queryByText("No integrity anchor available for this resource."),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /copy content hash/i })).toBeInTheDocument();
  });

  it("does not imply verification when no content hash is available", async () => {
    vi.mocked(fetchResourceMeta).mockResolvedValue({ ...mockResourceMeta, contentHash: null });

    render(
      <ResourcePreviewModal resourceId="res-1" onClose={mockOnClose} onCopyUrl={mockOnCopyUrl} />,
    );

    await waitFor(() => {
      expect(
        screen.getByText("No integrity anchor available for this resource."),
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: /copy content hash/i })).not.toBeInTheDocument();
  });

  it("recovers when a failed thumbnail source is replaced by a valid one", async () => {
    vi.mocked(fetchResourceMeta).mockResolvedValue({
      ...mockResourceMeta,
      thumbnailUrl: "https://cdn.example.com/broken.png",
    });

    const { rerender } = render(
      <ResourcePreviewModal resourceId="res-1" onClose={mockOnClose} onCopyUrl={mockOnCopyUrl} />,
    );

    const firstImg = await screen.findByRole("img", { name: /thumbnail/i });
    fireEvent.error(firstImg);

    await waitFor(() => {
      expect(screen.getByRole("img", { name: /no preview available/i })).toBeInTheDocument();
    });

    vi.mocked(fetchResourceMeta).mockResolvedValue({
      ...mockResourceMeta,
      thumbnailUrl: "https://cdn.example.com/valid.png",
    });
    rerender(
      <ResourcePreviewModal resourceId="res-2" onClose={mockOnClose} onCopyUrl={mockOnCopyUrl} />,
    );

    const secondImg = await screen.findByRole("img", { name: /thumbnail/i });
    expect(secondImg).toHaveAttribute("src", "https://cdn.example.com/valid.png");
    expect(screen.queryByRole("img", { name: /no preview available/i })).not.toBeInTheDocument();
  });

  it("shows the skeleton again when a loaded thumbnail source is replaced by a loading one", async () => {
    vi.mocked(fetchResourceMeta).mockResolvedValue({
      ...mockResourceMeta,
      thumbnailUrl: "https://cdn.example.com/first.png",
    });

    const { rerender } = render(
      <ResourcePreviewModal resourceId="res-1" onClose={mockOnClose} onCopyUrl={mockOnCopyUrl} />,
    );

    const firstImg = await screen.findByRole("img", { name: /thumbnail/i });
    fireEvent.load(firstImg);

    await waitFor(() => {
      expect(firstImg).toHaveClass("opacity-100");
    });

    vi.mocked(fetchResourceMeta).mockResolvedValue({
      ...mockResourceMeta,
      thumbnailUrl: "https://cdn.example.com/second.png",
    });
    rerender(
      <ResourcePreviewModal resourceId="res-2" onClose={mockOnClose} onCopyUrl={mockOnCopyUrl} />,
    );

    const secondImg = await screen.findByRole("img", { name: /thumbnail/i });
    expect(secondImg).toHaveAttribute("src", "https://cdn.example.com/second.png");
    expect(secondImg).toHaveClass("opacity-0");
  });

  it("shows the removed-listing recovery state on a not-found metadata response", async () => {
    vi.mocked(fetchResourceMeta).mockRejectedValueOnce(new ApiError("Not found", "http", 404));
    const onReturnToCatalog = vi.fn();

    render(
      <ResourcePreviewModal
        resourceId="res-1"
        onClose={mockOnClose}
        onCopyUrl={mockOnCopyUrl}
        onReturnToCatalog={onReturnToCatalog}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("This listing is no longer available")).toBeInTheDocument();
    });
    expect(screen.getByText("It may have been removed by its publisher.")).toBeInTheDocument();
    // Retrying a removed listing is pointless, so the generic error is not offered.
    expect(screen.queryByRole("button", { name: /try again/i })).not.toBeInTheDocument();

    // The recovery action returns to the (refreshed) catalog.
    await userEvent.click(screen.getByRole("button", { name: /browse the catalog/i }));
    expect(onReturnToCatalog).toHaveBeenCalledTimes(1);
  });

  it("treats a gone (410) listing as removed as well", async () => {
    vi.mocked(fetchResourceMeta).mockRejectedValueOnce(new ApiError("Gone", "http", 410));

    render(
      <ResourcePreviewModal resourceId="res-1" onClose={mockOnClose} onCopyUrl={mockOnCopyUrl} />,
    );

    await waitFor(() => {
      expect(screen.getByText("This listing is no longer available")).toBeInTheDocument();
    });
  });

  it("falls back to closing when no catalog handler is provided", async () => {
    vi.mocked(fetchResourceMeta).mockRejectedValueOnce(new ApiError("Not found", "http", 404));

    render(
      <ResourcePreviewModal resourceId="res-1" onClose={mockOnClose} onCopyUrl={mockOnCopyUrl} />,
    );

    await userEvent.click(await screen.findByRole("button", { name: /browse the catalog/i }));
    expect(mockOnClose).toHaveBeenCalledTimes(1);
  });
});
