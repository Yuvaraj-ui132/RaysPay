import React, { useEffect, useState } from "react";
import { capturePayment, createPayment, refundPayment } from "./api.js";
import {
  SCENARIO_OPTIONS,
  canCapturePayment,
  canRefundPayment,
  formatRupeesFromPaise,
  formatTime,
  getStatusBadge
} from "./paymentUi.js";

export default function App() {
  const [amountInput, setAmountInput] = useState("100");
  const [scenario, setScenario] = useState("success");
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [errorMessage, setErrorMessage] = useState("");
  const [connectionState, setConnectionState] = useState("reconnecting");
  const [payments, setPayments] = useState([]);
  const [balances, setBalances] = useState({ clearingPaise: 0, merchantPaise: 0, feesPaise: 0 });
  const [webhooks, setWebhooks] = useState([]);

  useEffect(() => {
    const source = new EventSource("/api/stream");

    source.onopen = () => {
      setConnectionState("connected");
    };

    source.onerror = () => {
      setConnectionState("reconnecting");
    };

    source.addEventListener("payment_status", (event) => {
      try {
        const payment = JSON.parse(event.data);
        setPayments((prev) => {
          const next = new Map(prev.map((p) => [p.id, p]));
          next.set(payment.id, payment);
          return Array.from(next.values()).sort(
            (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
          );
        });
      } catch {
        // ignore malformed event
      }
    });

    source.addEventListener("balances", (event) => {
      try {
        const nextBalances = JSON.parse(event.data);
        setBalances({
          clearingPaise: Number(nextBalances.clearingPaise ?? 0),
          merchantPaise: Number(nextBalances.merchantPaise ?? 0),
          feesPaise: Number(nextBalances.feesPaise ?? 0)
        });
      } catch {
        // ignore malformed event
      }
    });

    source.addEventListener("webhook_received", (event) => {
      try {
        const wh = JSON.parse(event.data);
        setWebhooks((prev) => {
          if (prev.some((item) => item.eventId === wh.eventId)) {
            return prev;
          }
          return [wh, ...prev].slice(0, 100);
        });
      } catch {
        // ignore malformed event
      }
    });

    return () => {
      source.close();
    };
  }, []);

  async function handleSubmit(event) {
    event.preventDefault();
    setErrorMessage("");

    const parsedAmount = Number(amountInput.trim());
    if (!Number.isInteger(parsedAmount) || parsedAmount < 1 || parsedAmount > 100000) {
      setErrorMessage("Enter a whole rupee amount between 1 and 100000.");
      return;
    }

    setSubmitting(true);
    try {
      await createPayment(parsedAmount, scenario);
    } catch (err) {
      setErrorMessage(err?.message || "Could not create payment.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCapture(paymentId) {
    setErrorMessage("");
    setBusyId(paymentId);
    try {
      await capturePayment(paymentId);
    } catch (err) {
      setErrorMessage(err?.message || "Could not capture payment.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleRefund(paymentId) {
    setErrorMessage("");
    setBusyId(paymentId);
    try {
      await refundPayment(paymentId);
    } catch (err) {
      setErrorMessage(err?.message || "Could not refund payment.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="page">
      <div className="test-banner" role="alert">
        TEST MODE — fake money. No real cards, no real payments.
      </div>

      <header className="topbar">
        <div>
          <h1 className="title">Rayspay Live Demo Dashboard</h1>
          <p className="subtitle">Local sandbox view of payments, ledger balances, and verified webhooks</p>
        </div>
        <div
          className={connectionState === "connected" ? "conn-pill conn-connected" : "conn-pill conn-reconnecting"}
          aria-live="polite"
        >
          <span className="conn-dot" aria-hidden="true" />
          {connectionState === "connected" ? "Connected" : "Reconnecting"}
        </div>
      </header>

      {errorMessage ? (
        <div className="error-box" role="alert">
          <span>{errorMessage}</span>
          <button
            type="button"
            className="btn-dismiss"
            onClick={() => setErrorMessage("")}
            aria-label="Dismiss error message"
          >
            Dismiss
          </button>
        </div>
      ) : null}

      <main className="grid">
        <section className="card" aria-labelledby="create-heading">
          <h2 id="create-heading" className="card-title">Create Payment</h2>
          <form onSubmit={handleSubmit} className="form" noValidate>
            <label htmlFor="amount-rupees" className="field-label">
              Amount (INR rupees)
            </label>
            <input
              id="amount-rupees"
              name="amountRupees"
              type="number"
              min="1"
              max="100000"
              step="1"
              required
              value={amountInput}
              onChange={(e) => setAmountInput(e.target.value)}
              className="input"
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

            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting ? "Creating..." : "Create payment"}
            </button>
          </form>
          <p className="hint">
            Uses fake money only. The merchant API key stays strictly on the server and is never sent to this page.
          </p>
        </section>

        <section className="card" aria-labelledby="payments-heading">
          <h2 id="payments-heading" className="card-title">Payments ({payments.length})</h2>
          {payments.length === 0 ? (
            <p className="empty">No payments yet. Create one on the left to watch live updates.</p>
          ) : (
            <ul className="payment-list">
              {payments.map((payment) => {
                const badge = getStatusBadge(payment.status);
                const captureEnabled = canCapturePayment(payment.status) && busyId !== payment.id;
                const refundEnabled = canRefundPayment(payment.status) && busyId !== payment.id;
                return (
                  <li key={payment.id} className="payment-row">
                    <div className="payment-top">
                      <span className="payment-amount">{formatRupeesFromPaise(payment.amountPaise)}</span>
                      <span className={badge.className}>{badge.label}</span>
                    </div>
                    <div className="payment-meta">
                      <span className="mono" title={payment.id}>
                        {payment.id.slice(0, 8)}...
                      </span>
                      <span>{formatTime(payment.createdAt)}</span>
                    </div>
                    <div className="payment-actions">
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={!captureEnabled}
                        onClick={() => handleCapture(payment.id)}
                      >
                        Capture
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger"
                        disabled={!refundEnabled}
                        onClick={() => handleRefund(payment.id)}
                      >
                        Refund
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <div className="right-col">
          <section className="card" aria-labelledby="balances-heading">
            <h2 id="balances-heading" className="card-title">Ledger Balances</h2>
            <div className="balance-grid">
              <div className="balance-card">
                <span className="balance-label">Clearing</span>
                <span className="balance-value">{formatRupeesFromPaise(balances.clearingPaise)}</span>
              </div>
              <div className="balance-card">
                <span className="balance-label">Merchant</span>
                <span className="balance-value">{formatRupeesFromPaise(balances.merchantPaise)}</span>
              </div>
              <div className="balance-card">
                <span className="balance-label">Platform fees</span>
                <span className="balance-value">{formatRupeesFromPaise(balances.feesPaise)}</span>
              </div>
            </div>
          </section>

          <section className="card" aria-labelledby="webhooks-heading">
            <h2 id="webhooks-heading" className="card-title">Webhooks received ({webhooks.length})</h2>
            {webhooks.length === 0 ? (
              <p className="empty">Waiting for verified webhooks from hookmend...</p>
            ) : (
              <ul className="webhook-list">
                {webhooks.map((wh) => (
                  <li key={wh.eventId} className="webhook-row">
                    <div className="webhook-top">
                      <span className="webhook-type">{wh.eventType}</span>
                      <span className="webhook-time">{formatTime(wh.receivedAt)}</span>
                    </div>
                    <div className="webhook-meta">
                      <span className={wh.signatureVerified ? "sig-ok" : "sig-bad"}>
                        {wh.signatureVerified ? "Signature verified" : "Signature invalid"}
                      </span>
                      {wh.paymentId ? <span className="mono">{wh.paymentId.slice(0, 8)}...</span> : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
