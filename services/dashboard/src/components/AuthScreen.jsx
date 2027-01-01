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
        <section className="demo-card auth-card" aria-labelledby="auth-title">
          <span className="mode-pill demo-pill">TEST MODE</span>
          <h1 id="auth-title" className="demo-title">
            {showingSignup ? "Create a merchant account" : "Sign in to Rayspay"}
          </h1>
          <p className="demo-subtitle">
            {showingSignup
              ? "Register your own isolated test-mode merchant with signed webhooks and live balance."
              : "Manage your isolated test-mode merchant, payments, hosted checkout, and webhooks."}
          </p>

          <div className="demo-warning" role="note">
            <strong>Pretend money only.</strong> Never enter real card numbers, real UPI IDs,
            or real bank details anywhere in this dashboard.
          </div>

          {signupEnabled ? (
            <div className="chip-row auth-tabs" role="tablist" aria-label="Authentication mode">
              <button
                type="button"
                role="tab"
                aria-selected={!showingSignup}
                className={!showingSignup ? "chip chip-active" : "chip"}
                onClick={() => setMode("login")}
              >
                Sign in
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={showingSignup}
                className={showingSignup ? "chip chip-active" : "chip"}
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

          <form onSubmit={handleSubmit} className="form auth-form" noValidate>
            {showingSignup ? (
              <>
                <label htmlFor="auth-business-name" className="field-label">
                  Business name
                </label>
                <input
                  id="auth-business-name"
                  name="businessName"
                  type="text"
                  autoComplete="organization"
                  required
                  value={businessName}
                  onChange={(e) => setBusinessName(e.target.value)}
                  className="input"
                />
              </>
            ) : null}

            <label htmlFor="auth-email" className="field-label">
              Email
            </label>
            <input
              id="auth-email"
              name="email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="input"
            />

            <label htmlFor="auth-password" className="field-label">
              Password
            </label>
            <input
              id="auth-password"
              name="password"
              type="password"
              autoComplete={showingSignup ? "new-password" : "current-password"}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="input"
            />
            {showingSignup ? (
              <p className="muted-cell auth-hint">Use 10–72 characters. No email verification in test mode.</p>
            ) : null}

            <button
              type="submit"
              className="btn btn-primary demo-cta"
              disabled={busy}
            >
              {busy
                ? (showingSignup ? "Creating account..." : "Signing in...")
                : (showingSignup ? "Create account" : "Sign in")}
            </button>
          </form>
        </section>
      </main>
    </div>
  );
}
