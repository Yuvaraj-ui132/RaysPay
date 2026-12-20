import React, { useEffect, useState } from "react";
import {
  calculateFeePaise,
  canCapturePayment,
  canRefundPayment,
  deriveVerificationSteps,
  formatDateTime,
  formatRupeesFromPaise,
  getStatusBadge
} from "../paymentUi.js";
import { IconCheck, IconClose, IconCopy, StatusIcon } from "./Icons.jsx";

export default function PaymentDrawer({ payment, webhooks, scenarioLabel, busyId, onCapture, onRefund, onClose }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!payment) return undefined;
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [payment, onClose]);

  useEffect(() => {
    setCopied(false);
  }, [payment?.id]);

  if (!payment) {
    return null;
  }

  const badge = getStatusBadge(payment.status);
  const feePaise = calculateFeePaise(payment.amountPaise);
  const netPaise = Math.max(0, Number(payment.amountPaise ?? 0) - feePaise);
  const steps = deriveVerificationSteps(payment, webhooks);
  const captureEnabled = canCapturePayment(payment.status) && busyId !== payment.id;
  const refundEnabled = canRefundPayment(payment.status) && busyId !== payment.id;

  async function handleCopyId() {
    try {
      await navigator.clipboard.writeText(payment.id);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard unavailable in restricted browser context
    }
  }

  return (
    <div className="drawer-backdrop" onClick={onClose} role="presentation">
      <aside
        className="drawer-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="drawer-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="drawer-header">
          <div>
            <h2 id="drawer-title" className="drawer-title">Payment Verification</h2>
            <div className="drawer-id-row">
              <span className="mono drawer-id">{payment.id}</span>
              <button
                type="button"
                className="icon-btn"
                onClick={handleCopyId}
                aria-label="Copy payment ID"
              >
                {copied ? <IconCheck /> : <IconCopy />}
              </button>
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close payment details">
            <IconClose />
          </button>
        </div>

        <div className="drawer-summary">
          <div className="drawer-amount-row">
            <span className="drawer-amount tabular-nums">{formatRupeesFromPaise(payment.amountPaise)}</span>
            <span className={badge.className}>
              <StatusIcon status={payment.status} />
              {badge.label}
            </span>
          </div>
          <div className="drawer-metrics">
            <div className="metric-item">
              <span className="metric-label">Fee (2%)</span>
              <span className="metric-val tabular-nums">{formatRupeesFromPaise(feePaise)}</span>
            </div>
            <div className="metric-item">
              <span className="metric-label">Net merchant</span>
              <span className="metric-val tabular-nums">{formatRupeesFromPaise(netPaise)}</span>
            </div>
            <div className="metric-item">
              <span className="metric-label">Scenario</span>
              <span className="metric-val mono">{scenarioLabel || "—"}</span>
            </div>
          </div>
          <div className="drawer-actions">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={!captureEnabled}
              onClick={() => onCapture(payment.id)}
            >
              Capture
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={!refundEnabled}
              onClick={() => onRefund(payment.id)}
            >
              Refund
            </button>
          </div>
        </div>

        <section className="stepper-section" aria-label="Verification timeline">
          <h3 className="stepper-heading">End-to-End Verification</h3>
          <ol className="stepper">
            {steps.map((step) => (
              <li key={step.key} className={`stepper-item stepper-${step.state}`}>
                <span className="stepper-marker" aria-hidden="true">
                  {step.state === "done" ? <IconCheck /> : step.state === "failed" ? "!" : ""}
                </span>
                <div className="stepper-content">
                  <div className="stepper-top">
                    <span className="stepper-label">{step.label}</span>
                    {step.timestamp ? (
                      <span className="stepper-time tabular-nums">{formatDateTime(step.timestamp)}</span>
                    ) : null}
                  </div>
                  <span className="stepper-detail">{step.detail}</span>
                </div>
              </li>
            ))}
          </ol>
        </section>
      </aside>
    </div>
  );
}
