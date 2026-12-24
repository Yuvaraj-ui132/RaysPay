import React, { useEffect, useMemo, useRef, useState } from "react";
import { capturePayment, createPayment, refundPayment } from "./api.js";
import logoDark from "./assets/rayspay-logo-dark.png";
import logoLight from "./assets/rayspay-logo-light.png";
import AnimatedNumber from "./components/AnimatedNumber.jsx";
import {
  IconCheck,
  IconCopy,
  IconLedger,
  IconMoon,
  IconOverview,
  IconPayments,
  IconPlus,
  IconSun,
  IconWebhooks,
  StatusIcon
} from "./components/Icons.jsx";
import NewPaymentModal from "./components/NewPaymentModal.jsx";
import PaymentDrawer from "./components/PaymentDrawer.jsx";
import {
  PAYMENT_STATUSES,
  canCapturePayment,
  canRefundPayment,
  computeKpis,
  filterPaymentsByStatus,
  formatRupeesFromPaise,
  formatTime,
  getStatusBadge
} from "./paymentUi.js";

const MAX_WEBHOOKS = 100;
const THEME_STORAGE_KEY = "rayspay-dashboard-theme";

function readInitialTheme() {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "light" || saved === "dark") {
      return saved;
    }
  } catch {
    // localStorage unavailable
  }
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return "light";
}

function CopyIdButton({ id }) {
  const [copied, setCopied] = useState(false);

  async function handleCopy(event) {
    event.stopPropagation();
    try {
      await navigator.clipboard.writeText(id);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard blocked
    }
  }

  return (
    <button
      type="button"
      className="copy-chip mono"
      onClick={handleCopy}
      aria-label={`Copy payment ID ${id}`}
      title={id}
    >
      <span>{id.slice(0, 8)}</span>
      {copied ? <IconCheck /> : <IconCopy />}
    </button>
  );
}

function PaymentsTable({ payments, scenariosById, pulsingIds, busyId, onSelect, onCapture, onRefund }) {
  if (payments.length === 0) {
    return (
      <div className="empty-state">
        <p className="empty-title">No payments match this view</p>
        <p className="empty-desc">Create a simulated payment to watch status transitions update live.</p>
      </div>
    );
  }

  return (
    <div className="table-wrap">
      <table className="payments-table">
        <thead>
          <tr>
            <th>Amount</th>
            <th>Status</th>
            <th>Payment ID</th>
            <th>Scenario</th>
            <th>Created</th>
            <th className="col-actions">Actions</th>
          </tr>
        </thead>
        <tbody>
          {payments.map((payment) => {
            const badge = getStatusBadge(payment.status);
            const isPulsing = pulsingIds.has(payment.id);
            const captureEnabled = canCapturePayment(payment.status) && busyId !== payment.id;
            const refundEnabled = canRefundPayment(payment.status) && busyId !== payment.id;
            const badgeClass = isPulsing ? `${badge.className} badge-pulse` : badge.className;

            return (
              <tr
                key={payment.id}
                className="payment-tr row-enter"
                onClick={() => onSelect(payment.id)}
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelect(payment.id);
                  }
                }}
              >
                <td className="amount-cell tabular-nums">{formatRupeesFromPaise(payment.amountPaise)}</td>
                <td>
                  <span className={badgeClass}>
                    <StatusIcon status={payment.status} />
                    {badge.label}
                  </span>
                </td>
                <td>
                  <CopyIdButton id={payment.id} />
                </td>
                <td className="mono muted-cell">{scenariosById.get(payment.id) ?? "—"}</td>
                <td className="muted-cell tabular-nums">{formatTime(payment.createdAt)}</td>
                <td className="col-actions" onClick={(e) => e.stopPropagation()}>
                  <div className="row-actions">
                    <button
                      type="button"
                      className="btn btn-sm btn-secondary"
                      disabled={!captureEnabled}
                      onClick={() => onCapture(payment.id)}
                    >
                      Capture
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      disabled={!refundEnabled}
                      onClick={() => onRefund(payment.id)}
                    >
                      Refund
                    </button>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function BalanceCards({ balances }) {
  return (
    <div className="balance-grid">
      <article className="balance-card balance-clearing">
        <span className="balance-label">Clearing account</span>
        <span className="balance-value">
          <AnimatedNumber value={balances.clearingPaise} format={formatRupeesFromPaise} />
        </span>
        <span className="balance-code mono">RAYSPAY-CLEARING (ASSET)</span>
      </article>
      <article className="balance-card balance-merchant">
        <span className="balance-label">Merchant payable</span>
        <span className="balance-value">
          <AnimatedNumber value={balances.merchantPaise} format={formatRupeesFromPaise} />
        </span>
        <span className="balance-code mono">RAYSPAY-MERCHANT (LIABILITY)</span>
      </article>
      <article className="balance-card balance-fees">
        <span className="balance-label">Platform fees</span>
        <span className="balance-value">
          <AnimatedNumber value={balances.feesPaise} format={formatRupeesFromPaise} />
        </span>
        <span className="balance-code mono">RAYSPAY-FEES (REVENUE)</span>
      </article>
    </div>
  );
}

function WebhooksFeed({ webhooks }) {
  if (webhooks.length === 0) {
    return (
      <div className="empty-state">
        <p className="empty-title">No webhooks delivered yet</p>
        <p className="empty-desc">Verified events delivered via hookmend will slide in here automatically.</p>
      </div>
    );
  }

  return (
    <ul className="webhook-list">
      {webhooks.map((wh) => (
        <li key={wh.eventId} className="webhook-item slide-in">
          <div className="webhook-top">
            <span className="event-chip mono">{wh.eventType}</span>
            <span className="muted-cell tabular-nums">{formatTime(wh.receivedAt)}</span>
          </div>
          <div className="webhook-bottom">
            <span className={wh.signatureVerified ? "sig-badge sig-ok" : "sig-badge sig-bad"}>
              {wh.signatureVerified ? (
                <>
                  <IconCheck /> Signature verified
                </>
              ) : (
                "Signature invalid"
              )}
            </span>
            {wh.paymentId ? <span className="mono muted-cell">{wh.paymentId.slice(0, 8)}</span> : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

const NAV_ITEMS = [
  { id: "overview", label: "Overview", icon: IconOverview },
  { id: "payments", label: "Payments", icon: IconPayments },
  { id: "webhooks", label: "Webhooks", icon: IconWebhooks },
  { id: "ledger", label: "Ledger", icon: IconLedger }
];

export default function App() {
  const [theme, setTheme] = useState(readInitialTheme);
  const [activeView, setActiveView] = useState("overview");
  const [statusFilter, setStatusFilter] = useState("all");
  const [modalOpen, setModalOpen] = useState(false);
  const [selectedPaymentId, setSelectedPaymentId] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [errorMessage, setErrorMessage] = useState("");
  const [connectionState, setConnectionState] = useState("reconnecting");
  const [hasLoaded, setHasLoaded] = useState(false);
  const [payments, setPayments] = useState([]);
  const [balances, setBalances] = useState({ clearingPaise: 0, merchantPaise: 0, feesPaise: 0 });
  const [webhooks, setWebhooks] = useState([]);
  const [scenariosById, setScenariosById] = useState(() => new Map());
  const [pulsingIds, setPulsingIds] = useState(() => new Set());
  const [toasts, setToasts] = useState([]);
  const initialWebhookHydratedRef = useRef(false);
  const prevStatusesRef = useRef(new Map());

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // localStorage unavailable
    }
  }, [theme]);

  useEffect(() => {
    const source = new EventSource("/api/stream");

    source.onopen = () => {
      setConnectionState("connected");
      // Short grace mark after connect so initial empty state stops showing skeleton
      setTimeout(() => setHasLoaded(true), 400);
    };

    source.onerror = () => {
      setConnectionState("reconnecting");
    };

    source.addEventListener("payment_status", (event) => {
      setHasLoaded(true);
      try {
        const payment = JSON.parse(event.data);
        const prevStatus = prevStatusesRef.current.get(payment.id);
        prevStatusesRef.current.set(payment.id, payment.status);

        if (prevStatus && prevStatus !== payment.status) {
          setPulsingIds((prev) => {
            const next = new Set(prev);
            next.add(payment.id);
            return next;
          });
          setTimeout(() => {
            setPulsingIds((prev) => {
              const next = new Set(prev);
              next.delete(payment.id);
              return next;
            });
          }, 700);
        }

        setPayments((prev) => {
          const next = new Map(prev.map((p) => [p.id, p]));
          next.set(payment.id, payment);
          return Array.from(next.values())
            .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
            .slice(0, 100);
        });
      } catch {
        // ignore malformed event
      }
    });

    source.addEventListener("balances", (event) => {
      setHasLoaded(true);
      initialWebhookHydratedRef.current = true;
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
      setHasLoaded(true);
      try {
        const wh = JSON.parse(event.data);
        let isNew = false;
        setWebhooks((prev) => {
          if (prev.some((item) => item.eventId === wh.eventId)) {
            return prev;
          }
          isNew = true;
          return [wh, ...prev].slice(0, MAX_WEBHOOKS);
        });
        if (initialWebhookHydratedRef.current && isNew) {
          const toastId = wh.eventId;
          setToasts((prev) => [
            { id: toastId, eventType: wh.eventType, verified: Boolean(wh.signatureVerified) },
            ...prev
          ].slice(0, 3));
          setTimeout(() => {
            setToasts((prev) => prev.filter((t) => t.id !== toastId));
          }, 3500);
        }
      } catch {
        // ignore malformed event
      }
    });

    return () => {
      source.close();
    };
  }, []);

  const kpis = useMemo(() => computeKpis(payments), [payments]);
  const filteredPayments = useMemo(
    () => filterPaymentsByStatus(payments, statusFilter),
    [payments, statusFilter]
  );
  const selectedPayment = useMemo(
    () => payments.find((p) => p.id === selectedPaymentId) ?? null,
    [payments, selectedPaymentId]
  );

  async function handleCreatePayment(amountRupees, scenario) {
    const created = await createPayment(amountRupees, scenario);
    setScenariosById((prev) => {
      const next = new Map(prev);
      next.set(created.id, scenario);
      return next;
    });
    return created;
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

  const viewTitle = NAV_ITEMS.find((n) => n.id === activeView)?.label ?? "Overview";

  return (
    <div className="shell">
      <aside className="sidebar" aria-label="Primary navigation">
        <div className="brand">
          <img src={logoDark} alt="" aria-hidden="true" className="brand-logo" />
          <span className="brand-sub">Sandbox</span>
        </div>

        <nav className="nav-list">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={active ? "nav-item nav-active" : "nav-item"}
                aria-current={active ? "page" : undefined}
                onClick={() => setActiveView(item.id)}
              >
                <Icon />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="sidebar-footer">
          <span className="mode-pill">TEST MODE</span>
          <p className="sidebar-note">Fake money only. Never enter real card or bank data.</p>
        </div>
      </aside>

      <div className="main-col">
        <div className="test-banner" role="alert">
          TEST MODE — fake money. No real cards, no real payments.
        </div>

        <header className="topbar">
          <div className="topbar-left">
            <img
              src={theme === "dark" ? logoDark : logoLight}
              alt="Rayspay"
              className="topbar-logo"
            />
            <h1 className="page-title">{viewTitle}</h1>
            <span className="topbar-badge">TEST MODE</span>
          </div>

          <div className="topbar-right">
            <div
              className={connectionState === "connected" ? "conn-pill conn-connected" : "conn-pill conn-reconnecting"}
              aria-live="polite"
            >
              <span className="conn-dot" aria-hidden="true" />
              {connectionState === "connected" ? "Connected" : "Reconnecting"}
            </div>

            <button
              type="button"
              className="icon-btn theme-btn"
              onClick={() => setTheme((prev) => (prev === "dark" ? "light" : "dark"))}
              aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
              title={theme === "dark" ? "Light mode" : "Dark mode"}
            >
              {theme === "dark" ? <IconSun /> : <IconMoon />}
            </button>

            <button type="button" className="btn btn-primary" onClick={() => setModalOpen(true)}>
              <IconPlus />
              <span>New payment</span>
            </button>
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

        <main className="content">
          {!hasLoaded ? (
            <div className="skeleton-grid" aria-label="Loading live data">
              <div className="skeleton-card" />
              <div className="skeleton-card" />
              <div className="skeleton-card" />
              <div className="skeleton-card" />
            </div>
          ) : null}

          {activeView === "overview" ? (
            <>
              <section aria-labelledby="kpi-heading">
                <div className="section-head">
                  <h2 id="kpi-heading" className="section-title">Session Metrics</h2>
                  <span className="section-caption">from the last 100 payments</span>
                </div>
                <div className="kpi-grid">
                  <article className="kpi-card">
                    <span className="kpi-label">Captured volume</span>
                    <span className="kpi-value">
                      <AnimatedNumber value={kpis.capturedVolumePaise} format={formatRupeesFromPaise} />
                    </span>
                    <span className="kpi-sub">{kpis.capturedCount} captured</span>
                  </article>
                  <article className="kpi-card">
                    <span className="kpi-label">Total payments</span>
                    <span className="kpi-value">
                      <AnimatedNumber value={kpis.totalPayments} format={(v) => String(v)} />
                    </span>
                    <span className="kpi-sub">from the last 100 payments</span>
                  </article>
                  <article className="kpi-card">
                    <span className="kpi-label">Success rate</span>
                    <span className="kpi-value tabular-nums">
                      {kpis.successRatePct === null ? "—" : `${kpis.successRatePct.toFixed(1)}%`}
                    </span>
                    <span className="kpi-sub">captured / (captured + failed)</span>
                  </article>
                  <article className="kpi-card">
                    <span className="kpi-label">Fees collected</span>
                    <span className="kpi-value">
                      <AnimatedNumber value={kpis.feesCollectedPaise} format={formatRupeesFromPaise} />
                    </span>
                    <span className="kpi-sub">2% on captured payments</span>
                  </article>
                </div>
              </section>

              <section aria-labelledby="overview-balances-heading" className="section-block">
                <div className="section-head">
                  <h2 id="overview-balances-heading" className="section-title">Ledger Balances</h2>
                  <span className="section-caption">live from LedgerGuard</span>
                </div>
                <BalanceCards balances={balances} />
              </section>

              <div className="split-grid section-block">
                <section className="card" aria-labelledby="recent-payments-heading">
                  <div className="card-head">
                    <h2 id="recent-payments-heading" className="card-title">Recent Payments</h2>
                    <button type="button" className="link-btn" onClick={() => setActiveView("payments")}>
                      View all
                    </button>
                  </div>
                  <PaymentsTable
                    payments={payments.slice(0, 8)}
                    scenariosById={scenariosById}
                    pulsingIds={pulsingIds}
                    busyId={busyId}
                    onSelect={setSelectedPaymentId}
                    onCapture={handleCapture}
                    onRefund={handleRefund}
                  />
                </section>

                <section className="card" aria-labelledby="recent-webhooks-heading">
                  <div className="card-head">
                    <h2 id="recent-webhooks-heading" className="card-title">Webhooks Received</h2>
                    <button type="button" className="link-btn" onClick={() => setActiveView("webhooks")}>
                      View all
                    </button>
                  </div>
                  <WebhooksFeed webhooks={webhooks.slice(0, 6)} />
                </section>
              </div>
            </>
          ) : null}

          {activeView === "payments" ? (
            <section className="card" aria-labelledby="all-payments-heading">
              <div className="card-head card-head-wrap">
                <h2 id="all-payments-heading" className="card-title">
                  Payments ({filteredPayments.length})
                </h2>
                <div className="chip-row" role="group" aria-label="Filter payments by status">
                  {["all", ...PAYMENT_STATUSES].map((status) => (
                    <button
                      key={status}
                      type="button"
                      className={statusFilter === status ? "filter-chip chip-active" : "filter-chip"}
                      aria-pressed={statusFilter === status}
                      onClick={() => setStatusFilter(status)}
                    >
                      {status === "all" ? "All" : getStatusBadge(status).label}
                    </button>
                  ))}
                </div>
              </div>
              <PaymentsTable
                payments={filteredPayments}
                scenariosById={scenariosById}
                pulsingIds={pulsingIds}
                busyId={busyId}
                onSelect={setSelectedPaymentId}
                onCapture={handleCapture}
                onRefund={handleRefund}
              />
            </section>
          ) : null}

          {activeView === "webhooks" ? (
            <section className="card" aria-labelledby="all-webhooks-heading">
              <div className="card-head">
                <h2 id="all-webhooks-heading" className="card-title">Live Webhooks ({webhooks.length})</h2>
                <span className="section-caption">delivered via hookmend (capped at {MAX_WEBHOOKS})</span>
              </div>
              <WebhooksFeed webhooks={webhooks} />
            </section>
          ) : null}

          {activeView === "ledger" ? (
            <section className="section-block" aria-labelledby="ledger-view-heading">
              <div className="section-head">
                <h2 id="ledger-view-heading" className="section-title">Double-Entry Ledger Accounts</h2>
                <span className="section-caption">clearing = merchant + platform fees on captured funds</span>
              </div>
              <BalanceCards balances={balances} />
              <div className="card section-block">
                <h3 className="card-title">Posting Rules</h3>
                <ul className="ledger-rules">
                  <li><strong>Authorized:</strong> hold record only — zero ledger entries posted.</li>
                  <li><strong>Captured:</strong> balanced 3-leg <span className="mono">PAYMENT</span> journal — DEBIT clearing, CREDIT merchant (net), CREDIT platform fees (2% rounded half up).</li>
                  <li><strong>Refunded:</strong> exact two-step reversal returning clearing, merchant, and fee postings to zero.</li>
                </ul>
              </div>
            </section>
          ) : null}
        </main>
      </div>

      <PaymentDrawer
        payment={selectedPayment}
        webhooks={webhooks}
        scenarioLabel={selectedPayment ? scenariosById.get(selectedPayment.id) : null}
        busyId={busyId}
        onCapture={handleCapture}
        onRefund={handleRefund}
        onClose={() => setSelectedPaymentId(null)}
      />

      <NewPaymentModal
        isOpen={modalOpen}
        payments={payments}
        onSubmitPayment={handleCreatePayment}
        onClose={() => setModalOpen(false)}
      />

      <div className="toast-stack" aria-live="polite" aria-label="Webhook notifications">
        {toasts.map((toast) => (
          <div key={toast.id} className="toast slide-in">
            <span className="toast-title">Webhook received</span>
            <span className="mono toast-type">{toast.eventType}</span>
            <span className={toast.verified ? "sig-ok toast-sig" : "sig-bad toast-sig"}>
              {toast.verified ? "Signature verified" : "Invalid signature"}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
