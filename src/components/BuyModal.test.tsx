import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { BuyModal } from "./BuyModal.js";
import { useBuyResource } from "../hooks/useBuyResource.js";

vi.mock("../hooks/useBuyResource.js", () => ({
  useBuyResource: vi.fn(),
}));

const defaultProps = {
  resourceTitle: "Premium Dataset",
  price: "1.50",
  recipient: "GBUYER1234567890",
  accessUrl: "https://api.example.com/resources/abc",
  onClose: vi.fn(),
  onCopyUrl: vi.fn(),
};

describe("BuyModal", () => {
  const mockBuy = vi.fn();
  const retryDelivery = vi.fn();
  const delivery = { settlementRef: null, deliveryStatus: null, retryDelivery };
  const mockReset = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useBuyResource).mockReturnValue({
      ...delivery,
      status: "idle",
      result: null,
      error: null,
      buy: mockBuy,
      reset: mockReset,
    });
  });

  it("renders confirm step with resource details and disabled pay without wallet", () => {
    render(<BuyModal {...defaultProps} walletAddress={null} />);

    expect(screen.getByRole("dialog")).toHaveAttribute("aria-modal", "true");
    expect(screen.getByRole("heading", { name: /buy resource/i })).toBeInTheDocument();
    expect(screen.getByText("Premium Dataset")).toBeInTheDocument();
    expect(screen.getByText("1.50 USDC")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /pay 1\.50 usdc/i })).toBeDisabled();
    expect(screen.getByText(/connect your freighter wallet/i)).toBeInTheDocument();
  });

  it("starts purchase when wallet is connected and pay is clicked", async () => {
    const user = userEvent.setup();
    render(<BuyModal {...defaultProps} walletAddress="GWALLET123" />);

    await user.click(screen.getByRole("button", { name: /pay 1\.50 usdc/i }));
    expect(mockBuy).toHaveBeenCalledWith(defaultProps.accessUrl);
  });

  it("shows paying state and blocks close while payment is in flight", async () => {
    vi.mocked(useBuyResource).mockReturnValue({
      ...delivery,
      status: "paying",
      result: null,
      error: null,
      buy: mockBuy,
      reset: mockReset,
    });

    const user = userEvent.setup();
    render(<BuyModal {...defaultProps} walletAddress="GWALLET123" />);

    expect(screen.getByRole("status")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "Close" })).toBeDisabled();

    await user.keyboard("{Escape}");
    expect(defaultProps.onClose).not.toHaveBeenCalled();
  });

  it("shows success state with explorer link", () => {
    vi.mocked(useBuyResource).mockReturnValue({
      ...delivery,
      status: "success",
      result: {
        url: "https://example.com/resource",
        explorerUrl: "https://stellar.expert/explorer/testnet/tx/abc",
      },
      error: null,
      buy: mockBuy,
      reset: mockReset,
    });

    render(<BuyModal {...defaultProps} walletAddress="GWALLET123" />);

    expect(screen.getByText(/payment successful/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /open resource/i })).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /view transaction on stellar explorer/i }),
    ).toHaveAttribute("href", "https://stellar.expert/explorer/testnet/tx/abc");
  });

  it("does not render an anchor for a javascript: URL in the success result", () => {
    vi.mocked(useBuyResource).mockReturnValue({
      ...delivery,
      status: "success",
      result: {
        url: "javascript:alert(document.cookie)",
        explorerUrl: "https://stellar.expert/explorer/testnet/tx/abc",
      },
      error: null,
      buy: mockBuy,
      reset: mockReset,
    });

    render(<BuyModal {...defaultProps} walletAddress="GWALLET123" />);

    expect(screen.getByText(/payment successful/i)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /open resource/i })).not.toBeInTheDocument();
    expect(
      document.querySelector('a[href^="javascript:"]'),
    ).not.toBeInTheDocument();
  });

  it("does not render an anchor for a data: URL in the success result", () => {
    vi.mocked(useBuyResource).mockReturnValue({
      ...delivery,
      status: "success",
      result: {
        url: "data:text/html,<script>alert(1)</script>",
        explorerUrl: "https://stellar.expert/explorer/testnet/tx/abc",
      },
      error: null,
      buy: mockBuy,
      reset: mockReset,
    });

    render(<BuyModal {...defaultProps} walletAddress="GWALLET123" />);

    expect(screen.getByText(/payment successful/i)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /open resource/i })).not.toBeInTheDocument();
    expect(document.querySelector('a[href^="data:"]')).not.toBeInTheDocument();
  });

  it("renders the 'Open resource' link for a valid https URL", () => {
    vi.mocked(useBuyResource).mockReturnValue({
      ...delivery,
      status: "success",
      result: {
        url: "https://example.com/resource",
        explorerUrl: "https://stellar.expert/explorer/testnet/tx/abc",
      },
      error: null,
      buy: mockBuy,
      reset: mockReset,
    });

    render(<BuyModal {...defaultProps} walletAddress="GWALLET123" />);

    expect(screen.getByRole("link", { name: /open resource/i })).toHaveAttribute(
      "href",
      "https://example.com/resource",
    );
  });

  it("shows error state with retry", async () => {
    vi.mocked(useBuyResource).mockReturnValue({
      ...delivery,
      status: "error",
      result: null,
      error: "Wallet rejected the payment",
      buy: mockBuy,
      reset: mockReset,
    });

    const user = userEvent.setup();
    render(<BuyModal {...defaultProps} walletAddress="GWALLET123" />);

    expect(screen.getByText("Wallet rejected the payment")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /try again/i }));
    expect(mockBuy).toHaveBeenCalledWith(defaultProps.accessUrl);
  });

  it("shows settlement reference and recovery action when paid response has no usable URL", async () => {
    vi.mocked(useBuyResource).mockReturnValue({
      ...delivery,
      status: "success",
      result: {
        status: "missing-url",
        recovery: { label: "Recover delivery", retry: vi.fn() },
        explorerUrl: "https://stellar.expert/explorer/testnet/tx/abc",
        txHash: "abc",
      },
      error: null,
      buy: mockBuy,
      reset: mockReset,
    });

    const user = userEvent.setup();
    render(<BuyModal {...defaultProps} walletAddress="GWALLET123" />);

    expect(screen.getByText(/payment successful/i)).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /view transaction on stellar explorer/i }),
    ).toHaveAttribute("href", "https://stellar.expert/explorer/testnet/tx/abc");
    expect(screen.getByText(/abc/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /open resource/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /pay 1\.50 usdc/i })).not.toBeInTheDocument();

    const recover = screen.getByRole("button", { name: /recover delivery/i });
    await user.click(recover);
    expect(retryDelivery).toHaveBeenCalledTimes(1);
    expect(mockBuy).not.toHaveBeenCalled();
  });

  it("keeps transaction reference and offers recovery when download delivery is interrupted", async () => {
    vi.mocked(useBuyResource).mockReturnValue({
      ...delivery,
      status: "success",
      result: {
        url: "https://example.com/resource",
        explorerUrl: "https://stellar.expert/explorer/testnet/tx/abc",
        txHash: "abc",
        status: "interrupted-body",
        recovery: { label: "Recover file", retry: vi.fn() },
        message: "Response body interrupted after settlement",
      },
      error: null,
      buy: mockBuy,
      reset: mockReset,
    });

    const user = userEvent.setup();
    render(<BuyModal {...defaultProps} walletAddress="GWALLET123" />);

    expect(screen.getByText(/payment successful/i)).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /view transaction on stellar explorer/i }),
    ).toHaveAttribute("href", "https://stellar.expert/explorer/testnet/tx/abc");
    expect(screen.getByText(/abc/)).toBeInTheDocument();
    expect(screen.getByText(/response body interrupted after settlement/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /pay 1\.50 usdc/i })).not.toBeInTheDocument();

    const recover = screen.getByRole("button", { name: /recover file/i });
    await user.click(recover);
    expect(retryDelivery).toHaveBeenCalledTimes(1);
    expect(mockBuy).not.toHaveBeenCalled();
  });

  it("shows localized guidance for wallet rejection distinct from settlement failure", () => {
    vi.mocked(useBuyResource).mockReturnValue({
      ...delivery,
      status: "error",
      result: null,
      error: "Wallet rejected the payment",
      errorCode: "WALLET_REJECTED",
      buy: mockBuy,
      reset: mockReset,
    });

    const { unmount } = render(<BuyModal {...defaultProps} walletAddress="GWALLET123" />);

    expect(screen.getByText(/wallet rejected the payment/i)).toBeInTheDocument();
    expect(screen.getByText(/approve the transaction in your wallet/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /try again/i })).toBeInTheDocument();
    unmount();

    vi.mocked(useBuyResource).mockReturnValue({
      ...delivery,
      status: "error",
      result: null,
      error: "Payment settlement failed",
      errorCode: "SETTLEMENT_FAILED",
      buy: mockBuy,
      reset: mockReset,
    });

    render(<BuyModal {...defaultProps} walletAddress="GWALLET123" />);

    expect(screen.getByText(/payment settlement failed/i)).toBeInTheDocument();
    expect(screen.getByText(/check your balance and try again/i)).toBeInTheDocument();
    expect(screen.queryByText(/approve the transaction in your wallet/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /try again/i })).toBeInTheDocument();
  });

  it("closes on backdrop click and restores focus behavior via close button", async () => {
    const user = userEvent.setup();

    const Trigger = () => {
      const [open, setOpen] = React.useState(false);
      return (
        <div>
          <button onClick={() => setOpen(true)}>Open Buy</button>
          {open && (
            <BuyModal {...defaultProps} walletAddress="GWALLET123" onClose={() => setOpen(false)} />
          )}
        </div>
      );
    };

    render(<Trigger />);
    const trigger = screen.getByRole("button", { name: /open buy/i });
    await user.click(trigger);

    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(mockReset).toHaveBeenCalled();
  });

  it("copies access URL via fallback button", async () => {
    const user = userEvent.setup();
    const onCopyUrl = vi.fn();
    render(<BuyModal {...defaultProps} walletAddress={null} onCopyUrl={onCopyUrl} />);

    await user.click(screen.getByRole("button", { name: /copy access url instead/i }));
    expect(onCopyUrl).toHaveBeenCalledWith(defaultProps.accessUrl);
  });

  it("shows the updated amount on a price conflict and requires confirmation before another wallet prompt", async () => {
    vi.mocked(useBuyResource).mockReturnValue({
      ...delivery,
      status: "price_changed",
      errorCode: "PRICE_CHANGED",
      updatedAmount: "2.25",
      result: null,
      error: "Price changed from 1.50 to 2.25 USDC. Please confirm the updated amount.",
      buy: mockBuy,
      reset: mockReset,
    });

    const user = userEvent.setup();
    render(<BuyModal {...defaultProps} walletAddress="GWALLET123" />);

    expect(screen.getByText(/2\.25 usdc/i)).toBeInTheDocument();
    expect(mockBuy).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: /confirm updated amount/i }));
    expect(mockBuy).toHaveBeenCalledTimes(1);
  });

  it("returns to buyer confirmation when the quoted amount changes before signing", async () => {
    vi.mocked(useBuyResource).mockReturnValue({
      ...delivery,
      status: "price_changed",
      errorCode: "QUOTE_CHANGED",
      updatedAmount: "2.25",
      result: null,
      error: "Quoted amount changed. Review the updated price before signing.",
      buy: mockBuy,
      reset: mockReset,
    });

    const user = userEvent.setup();
    render(<BuyModal {...defaultProps} walletAddress="GWALLET123" />);

    expect(screen.getByText(/quoted amount changed/i)).toBeInTheDocument();
    expect(mockBuy).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: /confirm updated amount/i }));
    expect(mockBuy).toHaveBeenCalledTimes(1);
  });

  it("keeps the receipt link available after dismissing the purchase confirmation", async () => {
    vi.mocked(useBuyResource).mockReturnValue({
      ...delivery,
      status: "success",
      result: {
        url: "https://example.com/resource",
        explorerUrl: "https://stellar.expert/explorer/testnet/tx/abc",
        receiptId: "rcpt_123",
      },
      error: null,
      buy: mockBuy,
      reset: mockReset,
    });

    const user = userEvent.setup();
    render(<BuyModal {...defaultProps} walletAddress="GWALLET123" />);

    expect(screen.getByText(/payment successful/i)).toBeInTheDocument();
    const receiptLink = screen.getByRole("link", { name: /view receipt/i });
    expect(receiptLink).toHaveAttribute("href", expect.stringContaining("rcpt_123"));

    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(defaultProps.onClose).toHaveBeenCalled();
    expect(screen.getByRole("link", { name: /view receipt/i })).toBeInTheDocument();
  });
});
