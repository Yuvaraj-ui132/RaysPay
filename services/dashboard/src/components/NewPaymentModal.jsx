import React, { useEffect, useState } from "react";
import { FAKE_PAYMENT_METHODS, SCENARIO_OPTIONS, formatRupeesFromPaise } from "../paymentUi.js";
import { IconCheck, IconClose } from "./Icons.jsx";

export default function NewPaymentModal({
  isOpen,
  payments,
  maxAmountRupees = 100_000,
  onSubmitPayment,
  onClose
}) {
  const [amountInput, setAmountInput] = useState("100");
  const [scenario, setScenario] = useState("success");
  const [method, setMethod] = useState("test_card");
  const [formError, setFormError] = useState("");
  const [phase, setPhase] = useState("form"); // form | creating | contacting | waiting | done | failed
  const [activePaymentId, setActivePaymentId] = useState(null);

  useEffect(() => {
    if (!isOpen) return undefined;
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen) {
      setFormError("");
      setPhase("form");
      setActivePaymentId(null);
    }
  }, [isOpen]);

  // Drive progress completion strictly from real SSE stream status
  useEffect(() => {
    if (!activePaymentId || phase !== "waiting") return;
    const match = payments.find((p) => p.id === activePaymentId);
    if (!match) return;
    if (match.status === "authorized" || match.status === "captured" || match.status === "refunded") {
      setPhase("done");
    } else if (match.status === "failed") {
      setPhase("failed");
    }
  }, [activePaymentId, payments, phase]);

  if (!isOpen) {
    return null;
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setFormError("");

    const parsedAmount = Number(amountInput.trim());
    if (!Number.isInteger(parsedAmount) || parsedAmount < 1 || parsedAmount > maxAmountRupees) {
      setFormError(`Enter a whole rupee amount between 1 and ${maxAmountRupees}.`);
      return;
    }

    setPhase("creating");
    try {
      const created = await onSubmitPayment(parsedAmount, scenario);
      setActivePaymentId(created.id);
      setPhase("contacting");
      // Short step transition to waiting while simulator callback arrives
      setTimeout(() => {
        setPhase((current) => (current === "contacting" ? "waiting" : current));
      }, 250);
    } catch (err) {
      setFormError(err?.message || "Could not create payment.");
      setPhase("form");
    }
  }

  const progressSteps = [
    {
      key: "creating",
      label: "Creating payment",
      state:
        phase === "creating" ? "in_progress" : "done"
    },
    {
      key: "contacting",
      label: "Contacting bank simulator",
      state:
        phase === "creating" ? "not_reached" : phase === "contacting" ? "in_progress" : "done"
    },
    {
      key: "waiting",
      label:
        phase === "done"
          ? "Bank authorized payment"
          : phase === "failed"
            ? "Bank declined payment"
            : "Waiting for callback",
      state:
        phase === "waiting"
          ? "in_progress"
          : phase === "done"
            ? "done"
            : phase === "failed"
              ? "failed"
              : "not_reached"
    }
  ];

  const amountPaise = Number.isInteger(Number(amountInput)) ? Number(amountInput) * 100 : 0;

  return (
    <div className="modal-backdrop" onClick={onClose} role="presentation">
      <div
        className="modal-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-payment-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div>
            <h2 id="new-payment-title" className="modal-title">New Simulated Payment</h2>
            <p className="modal-subtitle">Fake money only — no card numbers are requested or accepted.</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close new payment dialog">
            <IconClose />
          </button>
        </div>

        {formError ? (
          <div className="error-box error-compact" role="alert">
            <span>{formError}</span>
          </div>
        ) : null}

        {phase === "form" ? (
          <form onSubmit={handleSubmit} className="form" noValidate>
            <label htmlFor="amount-rupees" className="field-label">
              Amount (INR rupees)
            </label>
            <input
              id="amount-rupees"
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

            <label htmlFor="scenario-select" className="field-label">
              Simulator scenario
            </label>
            <select
              id="scenario-select"
              name="scenario"
              value={scenario}
              onChange={(e) => setScenario(e.target.value)}
              className="input"
            >
              {SCENARIO_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            <fieldset className="method-fieldset">
              <legend className="field-label">Simulated payment method</legend>
              <div className="method-grid">
                {FAKE_PAYMENT_METHODS.map((pm) => (
                  <label
                    key={pm.value}
                    className={method === pm.value ? "method-option method-active" : "method-option"}
                  >
                    <input
                      type="radio"
                      name="paymentMethod"
                      value={pm.value}
                      checked={method === pm.value}
                      onChange={(e) => setMethod(e.target.value)}
                    />
                    <span>{pm.label}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            <div className="modal-footer">
              <button type="button" className="btn btn-ghost" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary">
                Create payment ({formatRupeesFromPaise(amountPaise)})
              </button>
            </div>
          </form>
        ) : (
          <div className="progress-view" aria-live="polite">
            <ol className="stepper">
              {progressSteps.map((step) => (
                <li key={step.key} className={`stepper-item stepper-${step.state}`}>
                  <span className="stepper-marker" aria-hidden="true">
                    {step.state === "done" ? <IconCheck /> : step.state === "failed" ? "!" : ""}
                  </span>
                  <div className="stepper-content">
                    <span className="stepper-label">{step.label}</span>
                  </div>
                </li>
              ))}
            </ol>

            {phase === "done" ? (
              <div className="result-callout result-ok">
                Payment authorized via real simulator callback. You can now capture it from the payments table.
              </div>
            ) : null}
            {phase === "failed" ? (
              <div className="result-callout result-bad">
                Payment failed via simulator callback. No money was moved.
              </div>
            ) : null}

            <div className="modal-footer">
              {phase === "done" || phase === "failed" ? (
                <>
                  <button type="button" className="btn btn-ghost" onClick={() => setPhase("form")}>
                    Create another
                  </button>
                  <button type="button" className="btn btn-primary" onClick={onClose}>
                    Done
                  </button>
                </>
              ) : (
                <button type="button" className="btn btn-ghost" onClick={onClose}>
                  Continue in background
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
