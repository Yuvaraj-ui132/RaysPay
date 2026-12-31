import React from "react";
import logoDark from "../assets/rayspay-logo-dark.png";
import logoLight from "../assets/rayspay-logo-light.png";
import { IconMoon, IconSun } from "./Icons.jsx";

export default function DemoLanding({
  theme,
  onToggleTheme,
  limits,
  busy,
  errorMessage,
  noticeMessage,
  onStartDemo
}) {
  const ttlMin = limits?.sessionTtlMinutes ?? 30;
  const maxPayments = limits?.maxPayments ?? 20;
  const maxRupees = limits?.maxAmountRupees ?? 1000;

  return (
    <div className="demo-landing-page">
      <div className="test-banner" role="alert">
        TEST MODE — pretend money only. Do not enter real card details.
      </div>

      <header className="demo-landing-header">
        <img
          src={theme === "dark" ? logoDark : logoLight}
          alt="Rayspay"
          className="demo-landing-logo"
        />
        <button
          type="button"
          className="icon-btn theme-btn"
          onClick={onToggleTheme}
          aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          title={theme === "dark" ? "Light mode" : "Dark mode"}
        >
          {theme === "dark" ? <IconSun /> : <IconMoon />}
        </button>
      </header>

      <main className="demo-landing-main">
        <section className="demo-card" aria-labelledby="demo-title">
          <span className="mode-pill demo-pill">LOCALHOST SANDBOX</span>
          <h1 id="demo-title" className="demo-title">Try the Rayspay live sandbox</h1>
          <p className="demo-subtitle">
            Launch your own isolated temporary merchant with payments, hosted checkout,
            signed webhooks, and double-entry ledger updates — no signup required.
          </p>

          <div className="demo-warning" role="note">
            <strong>Pretend money only.</strong> Never enter real card numbers, real UPI IDs,
            or real bank details anywhere in this demo.
          </div>

          {noticeMessage ? (
            <div className="demo-notice" role="status">
              {noticeMessage}
            </div>
          ) : null}

          {errorMessage ? (
            <div className="error-box error-compact" role="alert">
              <span>{errorMessage}</span>
            </div>
          ) : null}

          <button
            type="button"
            className="btn btn-primary demo-cta"
            disabled={busy}
            onClick={onStartDemo}
          >
            {busy ? "Starting demo session..." : "Try demo"}
          </button>

          <ul className="demo-limits" aria-label="Demo session limits">
            <li>
              <strong>{ttlMin}-minute session</strong> — isolated temporary merchant with private live stream.
            </li>
            <li>
              <strong>Up to {maxPayments} payments</strong> — max Rs {maxRupees} per simulated payment or checkout.
            </li>
            <li>
              <strong>Auto-cleanup on expiry</strong> — webhook deactivated, merchant disabled, and receiver secret removed.
            </li>
            <li>
              <strong>Ledger entries are permanent</strong> — double-entry journal rows remain recorded in LedgerGuard.
            </li>
          </ul>
        </section>
      </main>
    </div>
  );
}
