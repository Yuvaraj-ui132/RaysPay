import React, { useState } from "react";
import logoDark from "../assets/rayspay-logo-dark.png";
import logoLight from "../assets/rayspay-logo-light.png";
import { IconMoon, IconSun } from "./Icons.jsx";

export default function AuthScreen({
  theme,
  onToggleTheme,
  signupEnabled,
  busy,
  errorMessage,
  noticeMessage,
  onLogin,
  onSignup
}) {
  const [mode, setMode] = useState("login");
  const [businessName, setBusinessName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  const showingSignup = signupEnabled && mode === "signup";

  function handleSubmit(event) {
    event.preventDefault();
    if (showingSignup) {
      onSignup(businessName.trim(), email.trim(), password);
    } else {
      onLogin(email.trim(), password);
    }
  }

  return (
    <div className="auth-page">
      <div className="test-banner auth-top-banner" role="alert">
        TEST MODE — pretend money only. Do not enter real card details.
      </div>

      <div className="auth-split">
        <aside className="auth-showcase" aria-label="Rayspay platform overview">
          <div className="auth-showcase-top">
            <img src={logoDark} alt="Rayspay" className="auth-showcase-logo" />
            <span className="auth-version-pill">Sandbox · v0.7.0</span>
          </div>

          <div className="auth-showcase-body">
            <h2 className="auth-showcase-title">
              Payments, double-entry ledger, and verified webhooks.
            </h2>
            <p className="auth-showcase-copy">
              Every merchant runs in complete isolation with HttpOnly Strict cookies,
              Hookmend HMAC delivery, and real-time LedgerGuard balances.
            </p>

            <div className="auth-flow-card" aria-label="Example test payment lifecycle">
              <div className="auth-flow-head">
                <span className="mono auth-flow-id">pay_9f3c...81a4</span>
                <span className="auth-flow-status">
                  <span className="auth-flow-dot" aria-hidden="true" />
                  Captured
                </span>
              </div>

              <div className="auth-flow-amount-row">
                <span className="auth-flow-amount tabular-nums">₹2,400.00</span>
                <span className="auth-flow-net tabular-nums">Net ₹2,352.00 · 2% fee</span>
              </div>

              <div className="auth-flow-steps">
                <div className="auth-flow-step">
                  <span className="auth-flow-step-title">
                    <span className="auth-step-dot auth-step-dot-auth" aria-hidden="true" />
                    Authorized
                  </span>
                  <span className="auth-flow-step-sub">Simulator</span>
                </div>
                <div className="auth-flow-step">
                  <span className="auth-flow-step-title">
                    <span className="auth-step-dot auth-step-dot-ledger" aria-hidden="true" />
                    Balanced
                  </span>
                  <span className="auth-flow-step-sub">LedgerGuard</span>
                </div>
                <div className="auth-flow-step">
                  <span className="auth-flow-step-title">
                    <span className="auth-step-dot auth-step-dot-hook" aria-hidden="true" />
                    Verified
                  </span>
                  <span className="auth-flow-step-sub">Hookmend HMAC</span>
                </div>
              </div>
              <p className="auth-flow-caption">Illustrative test-mode payment flow</p>
            </div>
          </div>

          <div className="auth-showcase-footer">
            <span>HttpOnly · SameSite=Strict</span>
            <span className="auth-footer-sep" aria-hidden="true">·</span>
            <span>Strict CSP</span>
            <span className="auth-footer-sep" aria-hidden="true">·</span>
            <span>Test mode only</span>
          </div>
        </aside>

        <main className="auth-form-pane">
          <div className="auth-pane-topbar">
            <img
              src={theme === "dark" ? logoDark : logoLight}
              alt="Rayspay"
              className="auth-mobile-logo"
            />
            <button
              type="button"
              className="icon-btn theme-btn auth-theme-btn"
              onClick={onToggleTheme}
              aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
              title={theme === "dark" ? "Light mode" : "Dark mode"}
            >
              {theme === "dark" ? <IconSun /> : <IconMoon />}
            </button>
          </div>

          <div className="auth-form-center">
            <section className="auth-card-elevated" aria-labelledby="auth-title">
              <div className="auth-card-head">
                <span className="auth-mode-badge">
                  <span className="auth-mode-dot" aria-hidden="true" />
                  TEST MODE
                </span>
                <h1 id="auth-title" className="auth-heading">
                  {showingSignup ? "Create a merchant account" : "Sign in to Rayspay"}
                </h1>
                <p className="auth-subheading">
                  {showingSignup
                    ? "Get your own isolated sandbox merchant with signed webhooks and live balance."
                    : "Manage your isolated test-mode merchant, payments, hosted checkout, and webhooks."}
                </p>
              </div>

              {signupEnabled ? (
                <div className="auth-segmented" role="tablist" aria-label="Authentication mode">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={!showingSignup}
                    className={!showingSignup ? "auth-seg-btn auth-seg-btn-active" : "auth-seg-btn"}
                    onClick={() => setMode("login")}
                  >
                    Sign in
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={showingSignup}
                    className={showingSignup ? "auth-seg-btn auth-seg-btn-active" : "auth-seg-btn"}
                    onClick={() => setMode("signup")}
                  >
                    Sign up
                  </button>
                </div>
              ) : null}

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

              <form onSubmit={handleSubmit} className="auth-form-grid" noValidate>
                {showingSignup ? (
                  <div className="auth-field">
                    <label htmlFor="auth-business-name" className="auth-label">
                      Business name
                    </label>
                    <input
                      id="auth-business-name"
                      name="businessName"
                      type="text"
                      autoComplete="organization"
                      placeholder="Acme Coffee Roasters"
                      required
                      value={businessName}
                      onChange={(e) => setBusinessName(e.target.value)}
                      className="auth-input"
                    />
                  </div>
                ) : null}

                <div className="auth-field">
                  <label htmlFor="auth-email" className="auth-label">
                    Email
                  </label>
                  <input
                    id="auth-email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    placeholder="ops@merchant.test"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="auth-input"
                  />
                </div>

                <div className="auth-field">
                  <label htmlFor="auth-password" className="auth-label">
                    Password
                  </label>
                  <input
                    id="auth-password"
                    name="password"
                    type="password"
                    autoComplete={showingSignup ? "new-password" : "current-password"}
                    placeholder={showingSignup ? "At least 10 characters" : "Enter your password"}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="auth-input"
                  />
                  {showingSignup ? (
                    <p className="auth-hint">Use 10–72 characters. No email verification in test mode.</p>
                  ) : null}
                </div>

                <button
                  type="submit"
                  className="auth-submit-btn"
                  disabled={busy}
                >
                  {busy
                    ? (showingSignup ? "Creating account..." : "Signing in...")
                    : (showingSignup ? "Create account" : "Sign in")}
                </button>
              </form>

              <div className="auth-safe-note" role="note">
                <strong>Pretend money only.</strong> Never enter real card numbers, real UPI IDs,
                or real bank details anywhere in this dashboard.
              </div>
            </section>
          </div>
        </main>
      </div>
    </div>
  );
}
