import React, { useCallback, useEffect, useState } from "react";
import { createPaymentLink, deactivatePaymentLink, listPaymentLinks } from "../api.js";
import { formatRupeesFromPaise } from "../paymentUi.js";
import { IconCheck, IconClose, IconCopy, IconPlus } from "./Icons.jsx";

export function describeLinkStatus(status) {
  switch (status) {
    case "active":
      return { label: "Ready to pay", className: "badge badge-captured" };
    case "payment_pending":
      return { label: "Payment in progress", className: "badge badge-authorized" };
    case "paid":
      return { label: "Paid", className: "badge badge-captured" };
    case "expired":
      return { label: "Expired", className: "badge badge-created" };
    case "deactivated":
      return { label: "Deactivated", className: "badge badge-failed" };
    default:
      return { label: status || "Unknown", className: "badge badge-created" };
  }
}

function formatDateTime(value) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function resolveExpiryIso(preset, customDateTime) {
  if (preset === "7d") return null; // server default = 7 days
  const now = Date.now();
  if (preset === "1h") return new Date(now + 60 * 60 * 1000).toISOString();
  if (preset === "24h") return new Date(now + 24 * 60 * 60 * 1000).toISOString();
  if (preset === "30d") return new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString();
  if (preset === "custom" && customDateTime) {
    const parsed = new Date(customDateTime);
    if (Number.isNaN(parsed.getTime())) return null;
    return parsed.toISOString();
  }
  return null;
}

export default function PaymentLinksView({
  isDemoMode,
  maxAmountRupees,
  maxPaymentLinks = 10,
  onAuthExpired,
  onOpenPayment
}) {
  const [links, setLinks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [formOpen, setFormOpen] = useState(true);
  const [amountInput, setAmountInput] = useState("250");
  const [description, setDescription] = useState("");
  const [feePayer, setFeePayer] = useState("merchant");
  const [expiryPreset, setExpiryPreset] = useState("7d");
  const [customExpiry, setCustomExpiry] = useState("");
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState("");
  const [copiedId, setCopiedId] = useState(null);
  const [confirmDeactivate, setConfirmDeactivate] = useState(null);
  const [deactivatingId, setDeactivatingId] = useState(null);
  const [demoLinkCount, setDemoLinkCount] = useState(0);

  const loadLinks = useCallback(async () => {
    setError("");
    try {
      const res = await listPaymentLinks();
      const rows = Array.isArray(res?.data) ? res.data : [];
      setLinks(rows);
      if (isDemoMode) {
        setDemoLinkCount(typeof res?.paymentLinkCount === "number" ? res.paymentLinkCount : rows.length);
      }
    } catch (err) {
      if (err?.status === 401 && onAuthExpired) {
        onAuthExpired(err.message);
        return;
      }
      setError(err?.message || "Could not load payment links");
    } finally {
      setLoading(false);
    }
  }, [isDemoMode, onAuthExpired]);

  useEffect(() => {
    void loadLinks();
  }, [loadLinks]);

  async function handleCreate(event) {
    event.preventDefault();
    setFormError("");
    const parsedAmount = Number(amountInput);
    if (!Number.isInteger(parsedAmount) || parsedAmount < 1 || parsedAmount > maxAmountRupees) {
      setFormError(`Enter a whole rupee amount between 1 and ${maxAmountRupees}.`);
      return;
    }
    const trimmedDesc = description.trim();
    if (trimmedDesc.length < 1 || trimmedDesc.length > 255) {
      setFormError("Enter a description (1 to 255 characters).");
      return;
    }
    let expiresAt = null;
    if (expiryPreset === "custom") {
      if (!customExpiry) {
        setFormError("Choose a custom expiry date and time.");
        return;
      }
      expiresAt = resolveExpiryIso("custom", customExpiry);
      if (!expiresAt || new Date(expiresAt).getTime() <= Date.now()) {
        setFormError("Expiry must be in the future.");
        return;
      }
    } else {
      expiresAt = resolveExpiryIso(expiryPreset, "");
    }

    setCreating(true);
    try {
      const created = await createPaymentLink({
        amountRupees: parsedAmount,
        description: trimmedDesc,
        feePayer,
        expiresAt
      });
      setLinks((prev) => [created, ...prev.filter((item) => item.id !== created.id)]);
      if (isDemoMode) {
        setDemoLinkCount((prev) =>
          typeof created?.paymentLinkCount === "number" ? created.paymentLinkCount : prev + 1
        );
      }
      setDescription("");
      setAmountInput("250");
      setExpiryPreset("7d");
      setCustomExpiry("");
    } catch (err) {
      if (err?.status === 401 && onAuthExpired) {
        onAuthExpired(err.message);
        return;
      }
      setFormError(err?.message || "Could not create payment link");
    } finally {
      setCreating(false);
    }
  }

  async function handleCopy(link) {
    if (!link?.url) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setCopiedId(link.id);
      setTimeout(() => setCopiedId((prev) => (prev === link.id ? null : prev)), 1800);
    } catch {
      setError("Could not copy automatically. Use the Open button or copy from the link box.");
    }
  }

  async function handleConfirmDeactivate() {
    if (!confirmDeactivate) return;
    const targetId = confirmDeactivate.id;
    setDeactivatingId(targetId);
    setError("");
    try {
      const updated = await deactivatePaymentLink(targetId);
      setLinks((prev) => prev.map((item) => (item.id === targetId ? updated : item)));
      setConfirmDeactivate(null);
    } catch (err) {
      if (err?.status === 401 && onAuthExpired) {
        onAuthExpired(err.message);
        return;
      }
      setError(err?.message || "Could not deactivate payment link");
      setConfirmDeactivate(null);
      await loadLinks();
    } finally {
      setDeactivatingId(null);
    }
  }

  const demoLimitReached = isDemoMode && demoLinkCount >= maxPaymentLinks;

  return (
    <div className="pl-page">
      <section className="card" aria-labelledby="pl-create-heading">
        <div className="card-head card-head-wrap">
          <div>
            <h2 id="pl-create-heading" className="card-title">Create Payment Link</h2>
            <p className="pl-subtitle">
              Share a reusable hosted link. Each link accepts one successful payment and lets customers retry after a failure.
            </p>
          </div>
          <div className="pl-head-right">
            {isDemoMode ? (
              <span className="pl-quota tabular-nums">
                Links used: <strong>{demoLinkCount}/{maxPaymentLinks}</strong>
              </span>
            ) : null}
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => setFormOpen((prev) => !prev)}
            >
              {formOpen ? "Hide form" : "New link"}
            </button>
          </div>
        </div>

        {formOpen ? (
          <form onSubmit={handleCreate} className="pl-form" noValidate>
            {formError ? (
              <div className="error-box error-compact" role="alert">
                <span>{formError}</span>
              </div>
            ) : null}

            <div className="pl-form-grid">
              <div className="pl-field">
                <label htmlFor="pl-amount" className="field-label">
                  Amount (Rs)
                </label>
                <input
                  id="pl-amount"
                  name="amountRupees"
                  type="number"
                  min={1}
                  max={maxAmountRupees}
                  step={1}
                  required
                  value={amountInput}
                  onChange={(e) => setAmountInput(e.target.value)}
                  className="input tabular-nums"
                />
                <span className="pl-help">Whole rupees, max Rs {maxAmountRupees}</span>
              </div>

              <div className="pl-field pl-field-wide">
                <label htmlFor="pl-description" className="field-label">
                  Description
                </label>
                <input
                  id="pl-description"
                  name="description"
                  type="text"
                  maxLength={255}
                  placeholder="Invoice #104 — Design deposit"
                  required
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="input"
                />
              </div>

              <div className="pl-field">
                <label htmlFor="pl-fee-payer" className="field-label">
                  Who pays the fee
                </label>
                <select
                  id="pl-fee-payer"
                  name="feePayer"
                  value={feePayer}
                  onChange={(e) => setFeePayer(e.target.value)}
                  className="input"
                >
                  <option value="merchant">Merchant absorbs 2% fee</option>
                  <option value="customer">Customer pays 2% fee</option>
                </select>
              </div>

              <div className="pl-field">
                <label htmlFor="pl-expiry" className="field-label">
                  Link expiry
                </label>
                <select
                  id="pl-expiry"
                  name="expiryPreset"
                  value={expiryPreset}
                  onChange={(e) => setExpiryPreset(e.target.value)}
                  className="input"
                >
                  <option value="1h">1 hour</option>
                  <option value="24h">24 hours</option>
                  <option value="7d">7 days (default)</option>
                  <option value="30d">30 days</option>
                  <option value="custom">Custom date &amp; time</option>
                </select>
              </div>

              {expiryPreset === "custom" ? (
                <div className="pl-field pl-field-wide">
                  <label htmlFor="pl-custom-expiry" className="field-label">
                    Custom expiry date &amp; time
                  </label>
                  <input
                    id="pl-custom-expiry"
                    type="datetime-local"
                    value={customExpiry}
                    onChange={(e) => setCustomExpiry(e.target.value)}
                    className="input"
                  />
                </div>
              ) : null}
            </div>

            <div className="pl-form-actions">
              <button
                type="submit"
                className="btn btn-primary"
                disabled={creating || demoLimitReached}
              >
                <IconPlus />
                <span>{creating ? "Creating..." : demoLimitReached ? "Demo limit reached" : "Create payment link"}</span>
              </button>
            </div>
          </form>
        ) : null}
      </section>

      <section className="card" aria-labelledby="pl-list-heading">
        <div className="card-head card-head-wrap">
          <h2 id="pl-list-heading" className="card-title">
            Your Payment Links ({links.length})
          </h2>
          <button type="button" className="btn btn-sm btn-ghost" onClick={loadLinks} disabled={loading}>
            Refresh
          </button>
        </div>

        {error ? (
          <div className="error-box error-compact" role="alert">
            <span>{error}</span>
          </div>
        ) : null}

        {loading ? (
          <div className="empty-state">
            <p className="empty-desc">Loading payment links...</p>
          </div>
        ) : links.length === 0 ? (
          <div className="empty-state">
            <p className="empty-title">No payment links yet</p>
            <p className="empty-desc">Create a payment link above to share a hosted checkout page.</p>
          </div>
        ) : (
          <ul className="pl-list">
            {links.map((link) => {
              const badge = describeLinkStatus(link.status);
              const canDeactivate = link.status === "active" || link.status === "payment_pending";
              const isCopied = copiedId === link.id;
              return (
                <li key={link.id} className="pl-item">
                  <div className="pl-item-main">
                    <div className="pl-item-title-row">
                      <span className="pl-item-desc">{link.description}</span>
                      <span className={badge.className}>{badge.label}</span>
                    </div>
                    <div className="pl-item-meta">
                      <span className="amount-cell tabular-nums">{formatRupeesFromPaise(link.amountPaise)}</span>
                      <span className="muted-cell">
                        Fee: {link.feePayer === "customer" ? "customer pays" : "merchant pays"}
                      </span>
                      <span className="muted-cell tabular-nums">
                        Expires: {formatDateTime(link.expiresAt)}
                      </span>
                    </div>
                    {link.url ? (
                      <div className="pl-url-row mono">{link.url}</div>
                    ) : null}
                    {link.paidPaymentId ? (
                      <div className="pl-paid-row">
                        <span className="muted-cell">Payment:</span>
                        <button
                          type="button"
                          className="link-btn mono"
                          onClick={() => onOpenPayment?.(link.paidPaymentId)}
                        >
                          {link.paidPaymentId}
                        </button>
                      </div>
                    ) : null}
                  </div>

                  <div className="pl-item-actions">
                    {link.url ? (
                      <>
                        <button
                          type="button"
                          className="btn btn-sm btn-secondary"
                          onClick={() => handleCopy(link)}
                        >
                          {isCopied ? <IconCheck /> : <IconCopy />}
                          <span>{isCopied ? "Copied" : "Copy link"}</span>
                        </button>
                        <a
                          href={link.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn btn-sm btn-ghost checkout-open-link"
                        >
                          Open
                        </a>
                      </>
                    ) : null}
                    {canDeactivate ? (
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        disabled={deactivatingId === link.id}
                        onClick={() => setConfirmDeactivate(link)}
                      >
                        Deactivate
                      </button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {confirmDeactivate ? (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={() => {
            if (!deactivatingId) setConfirmDeactivate(null);
          }}
        >
          <div
            className="modal-panel"
            role="dialog"
            aria-modal="true"
            aria-labelledby="pl-deactivate-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <div>
                <h2 id="pl-deactivate-title" className="modal-title">Deactivate payment link?</h2>
                <p className="modal-subtitle">{confirmDeactivate.description}</p>
              </div>
              <button
                type="button"
                className="icon-btn"
                aria-label="Cancel deactivation"
                disabled={Boolean(deactivatingId)}
                onClick={() => setConfirmDeactivate(null)}
              >
                <IconClose />
              </button>
            </div>
            <p className="checkout-hint">
              Customers will no longer be able to start a new payment with this link. Any payment already started will still complete.
            </p>
            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-ghost"
                disabled={Boolean(deactivatingId)}
                onClick={() => setConfirmDeactivate(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                disabled={Boolean(deactivatingId)}
                onClick={handleConfirmDeactivate}
              >
                {deactivatingId ? "Deactivating..." : "Deactivate link"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
