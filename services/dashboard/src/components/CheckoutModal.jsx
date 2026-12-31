import React, { useEffect, useState } from "react";
import { formatRupeesFromPaise } from "../paymentUi.js";
import { IconClose } from "./Icons.jsx";

export default function CheckoutModal({
  isOpen,
  maxAmountRupees = 100_000,
  onCreateSession,
  onClose
}) {
  const [amountInput, setAmountInput] = useState("100");
  const [feePayer, setFeePayer] = useState("merchant");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [createdSession, setCreatedSession] = useState(null);

  useEffect(() => {
    if (!isOpen) {
      setError("");
      setCreatedSession(null);
      setBusy(false);
      return undefined;
    }
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) {
    return null;
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError("");
    const parsedAmount = Number(amountInput.trim());
    if (!Number.isInteger(parsedAmount) || parsedAmount < 1 || parsedAmount > maxAmountRupees) {
      setError(`Enter a whole rupee amount between 1 and ${maxAmountRupees}.`);
      return;
    }
    setBusy(true);
    try {
      const session = await onCreateSession(parsedAmount, feePayer);
      setCreatedSession(session);
    } catch (err) {
      setError(err?.message || "Could not create checkout session.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose} role="presentation">
      <div
        className="modal-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="checkout-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div>
            <h2 id="checkout-modal-title" className="modal-title">Hosted Checkout</h2>
            <p className="modal-subtitle">Pretend money only — opens the sandbox checkout page in a new tab.</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close hosted checkout dialog">
            <IconClose />
          </button>
        </div>

        {error ? (
          <div className="error-box error-compact" role="alert">
            <span>{error}</span>
          </div>
        ) : null}

        {!createdSession ? (
          <form onSubmit={handleSubmit} className="form" noValidate>
            <label htmlFor="checkout-amount-rupees" className="field-label">
              Amount (INR rupees)
            </label>
            <input
              id="checkout-amount-rupees"
              name="amountRupees"
              type="number"
              min="1"
              max={maxAmountRupees}
              step="1"
              required
              value={amountInput}
              onChange={(e) => setAmountInput(e.target.value)}
              className="input tabular-nums"
            />

            <label htmlFor="checkout-fee-payer" className="field-label">
              Fee payer
            </label>
            <select
              id="checkout-fee-payer"
              name="feePayer"
              value={feePayer}
              onChange={(e) => setFeePayer(e.target.value)}
              className="input"
            >
              <option value="merchant">Merchant pays fee (2%)</option>
              <option value="customer">Customer pays fee (2%)</option>
            </select>

            <div className="modal-footer">
              <button type="button" className="btn btn-ghost" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? "Creating link..." : "Create checkout link"}
              </button>
            </div>
          </form>
        ) : (
          <div className="checkout-result">
            <div className="result-callout result-ok">
              Checkout session ready for {formatRupeesFromPaise(createdSession.amountPaise)}.
            </div>
            <p className="checkout-hint">
              Complete the simulated payment in the checkout tab; status and webhook updates appear here live.
            </p>
            <div className="checkout-url-box mono">{createdSession.url}</div>
            <div className="modal-footer">
              <button type="button" className="btn btn-ghost" onClick={onClose}>
                Done
              </button>
              <a
                href={createdSession.url}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-primary checkout-open-link"
              >
                Open checkout
              </a>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
