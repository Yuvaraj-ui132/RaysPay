// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../src/App.jsx";
import {
  canCapturePayment,
  canRefundPayment,
  computeKpis,
  deriveVerificationSteps,
  filterPaymentsByStatus,
  formatRupeesFromPaise,
  getStatusBadge
} from "../src/paymentUi.js";

class MockEventSource {
  constructor() {
    this.listeners = new Map();
    MockEventSource.instances.push(this);
  }
  addEventListener(name, fn) {
    this.listeners.set(name, fn);
  }
  emit(name, data) {
    const fn = this.listeners.get(name);
    if (fn) fn({ data: JSON.stringify(data) });
  }
  close() {}
}
MockEventSource.instances = [];

describe("paymentUi status badge and action rules", () => {
  it("maps every payment status to its badge label and class", () => {
    expect(getStatusBadge("created")).toEqual({ label: "Created", className: "badge badge-created" });
    expect(getStatusBadge("authorized")).toEqual({ label: "Authorized", className: "badge badge-authorized" });
    expect(getStatusBadge("captured")).toEqual({ label: "Captured", className: "badge badge-captured" });
    expect(getStatusBadge("failed")).toEqual({ label: "Failed", className: "badge badge-failed" });
    expect(getStatusBadge("refunded")).toEqual({ label: "Refunded", className: "badge badge-refunded" });
  });

  it("enables Capture only for authorized and Refund only for captured", () => {
    for (const status of ["created", "authorized", "captured", "failed", "refunded"]) {
      expect(canCapturePayment(status)).toBe(status === "authorized");
      expect(canRefundPayment(status)).toBe(status === "captured");
    }
  });

  it("formats paise as Rs amounts", () => {
    expect(formatRupeesFromPaise(10_000)).toBe("Rs 100.00");
    expect(formatRupeesFromPaise(9_800)).toBe("Rs 98.00");
    expect(formatRupeesFromPaise(0)).toBe("Rs 0.00");
  });
});

describe("KPI math and status filtering", () => {
  it("handles zero payments without dividing by zero", () => {
    expect(computeKpis([])).toEqual({
      totalPayments: 0,
      capturedCount: 0,
      failedCount: 0,
      capturedVolumePaise: 0,
      feesCollectedPaise: 0,
      successRatePct: null
    });
  });

  it("computes real volume, fees, and success rate from captured and failed payments", () => {
    const kpis = computeKpis([
      { id: "1", status: "captured", amountPaise: 10_000 },
      { id: "2", status: "captured", amountPaise: 5_000 },
      { id: "3", status: "failed", amountPaise: 2_000 },
      { id: "4", status: "created", amountPaise: 1_000 },
      { id: "5", status: "authorized", amountPaise: 3_000 }
    ]);
    expect(kpis.totalPayments).toBe(5);
    expect(kpis.capturedCount).toBe(2);
    expect(kpis.failedCount).toBe(1);
    expect(kpis.capturedVolumePaise).toBe(15_000);
    expect(kpis.feesCollectedPaise).toBe(300);
    expect(kpis.successRatePct).toBe(66.7);
  });

  it("filters payments by status cleanly", () => {
    const list = [
      { id: "1", status: "created" },
      { id: "2", status: "captured" },
      { id: "3", status: "failed" }
    ];
    expect(filterPaymentsByStatus(list, "all")).toHaveLength(3);
    expect(filterPaymentsByStatus(list, "captured").map((p) => p.id)).toEqual(["2"]);
    expect(filterPaymentsByStatus(list, "refunded")).toHaveLength(0);
  });
});

describe("verification stepper derivation", () => {
  const pid = "11111111-1111-4111-8111-111111111111";

  it("derives all statuses including failed and refunded without inventing timestamps", () => {
    const createdSteps = deriveVerificationSteps({ id: pid, status: "created", amountPaise: 10_000, createdAt: "2026-12-20T10:00:00Z" }, []);
    expect(createdSteps.find((s) => s.key === "created").state).toBe("done");
    expect(createdSteps.find((s) => s.key === "sent_to_simulator").state).toBe("in_progress");
    expect(createdSteps.find((s) => s.key === "sent_to_simulator").timestamp).toBeNull();
    expect(createdSteps.find((s) => s.key === "captured").state).toBe("not_reached");
    expect(createdSteps.find((s) => s.key === "ledger_posted").state).toBe("not_reached");

    const authSteps = deriveVerificationSteps({ id: pid, status: "authorized", amountPaise: 10_000, createdAt: "t0" }, []);
    expect(authSteps.find((s) => s.key === "bank_response").state).toBe("done");
    expect(authSteps.find((s) => s.key === "captured").state).toBe("in_progress");
    expect(authSteps.find((s) => s.key === "bank_response").timestamp).toBeNull();

    const failedSteps = deriveVerificationSteps(
      { id: pid, status: "failed", amountPaise: 10_000, createdAt: "t0" },
      [{ eventId: "w1", eventType: "payment.failed", paymentId: pid, signatureVerified: true, receivedAt: "t1" }]
    );
    expect(failedSteps.find((s) => s.key === "bank_response").state).toBe("failed");
    expect(failedSteps.find((s) => s.key === "bank_response").timestamp).toBe("t1");
    expect(failedSteps.find((s) => s.key === "ledger_posted").state).toBe("not_reached");
    expect(failedSteps.find((s) => s.key === "refunded").state).toBe("not_reached");

    const capSteps = deriveVerificationSteps(
      { id: pid, status: "captured", amountPaise: 10_000, createdAt: "t0" },
      [
        { eventId: "w1", eventType: "payment.created", paymentId: pid, signatureVerified: true, receivedAt: "t1" },
        { eventId: "w2", eventType: "payment.authorized", paymentId: pid, signatureVerified: true, receivedAt: "t2" },
        { eventId: "w3", eventType: "payment.captured", paymentId: pid, signatureVerified: true, receivedAt: "t3" }
      ]
    );
    expect(capSteps.find((s) => s.key === "captured").state).toBe("done");
    expect(capSteps.find((s) => s.key === "ledger_posted").state).toBe("done");
    expect(capSteps.find((s) => s.key === "webhooks_verified").state).toBe("done");
    expect(capSteps.find((s) => s.key === "webhooks_verified").detail).toContain("signature verified");
    expect(capSteps.find((s) => s.key === "refunded").state).toBe("not_reached");

    const refSteps = deriveVerificationSteps(
      { id: pid, status: "refunded", amountPaise: 10_000, createdAt: "t0" },
      [
        { eventId: "w1", eventType: "payment.created", paymentId: pid, signatureVerified: true, receivedAt: "t1" },
        { eventId: "w2", eventType: "payment.authorized", paymentId: pid, signatureVerified: true, receivedAt: "t2" },
        { eventId: "w3", eventType: "payment.captured", paymentId: pid, signatureVerified: true, receivedAt: "t3" },
        { eventId: "w4", eventType: "payment.refunded", paymentId: pid, signatureVerified: true, receivedAt: "t4" }
      ]
    );
    expect(refSteps.find((s) => s.key === "refunded").state).toBe("done");
    expect(refSteps.find((s) => s.key === "refunded").timestamp).toBe("t4");

    const invalidSigSteps = deriveVerificationSteps(
      { id: pid, status: "captured", amountPaise: 10_000, createdAt: "t0" },
      [{ eventId: "w1", eventType: "payment.captured", paymentId: pid, signatureVerified: false, receivedAt: "t1" }]
    );
    expect(invalidSigSteps.find((s) => s.key === "webhooks_verified").state).toBe("failed");
  });
});

function stubActiveAuthSession() {
  vi.stubGlobal("fetch", vi.fn(async (url) => {
    if (url === "/api/auth/session") {
      return {
        ok: true,
        text: async () => JSON.stringify({
          demoMode: false,
          active: true,
          signupEnabled: false,
          merchantId: "33333333-3333-4333-8333-333333333333",
          name: "Test Merchant",
          displayName: "Test Merchant",
          email: "merchant@example.com"
        })
      };
    }
    return { ok: false, status: 404, text: async () => "{}" };
  }));
}

describe("App component", () => {
  afterEach(() => {
    cleanup();
    MockEventSource.instances = [];
    vi.unstubAllGlobals();
  });

  it("shows TEST MODE banner, fake payment method options, and zero inline styles", async () => {
    vi.stubGlobal("EventSource", MockEventSource);
    stubActiveAuthSession();
    const { container } = render(<App />);

    expect(await screen.findByText("TEST MODE — fake money. No real cards, no real payments.")).toBeTruthy();
    const es = MockEventSource.instances[0];
    expect(es).toBeTruthy();

    // Emit a live payment so table and drawer render
    act(() => {
      es.emit("payment_status", {
        id: "22222222-2222-4222-8222-222222222222",
        status: "authorized",
        amountPaise: 10_000,
        currency: "INR",
        createdAt: "2026-12-20T10:00:00.000Z"
      });
      es.emit("balances", { merchantPaise: 9_800, currency: "INR", asOf: "2026-12-27T06:00:00Z", unavailable: false });
    });

    // Only merchant payable balance is rendered; global clearing/fee cards are removed
    expect(screen.getByText("Merchant payable")).toBeTruthy();
    expect(screen.queryByText("Clearing account")).toBeNull();
    expect(screen.queryByText("Platform fees")).toBeNull();
    expect(screen.queryByText(/RAYSPAY-CLEARING/)).toBeNull();
    expect(screen.queryByText(/RAYSPAY-FEES/)).toBeNull();

    // Open New payment modal and verify scenarios + no card inputs
    fireEvent.click(screen.getByRole("button", { name: /New payment/i }));
    const options = Array.from(screen.getByLabelText("Simulator scenario").querySelectorAll("option")).map(
      (o) => o.value
    );
    expect(options).toEqual([
      "success",
      "insufficient_funds",
      "bank_timeout",
      "late_callback",
      "duplicate_callback",
      "out_of_order",
      "random"
    ]);
    expect(screen.getByText("Test Card (simulator)")).toBeTruthy();
    expect(screen.getByText("Test UPI (simulator)")).toBeTruthy();
    expect(container.querySelectorAll("[style]").length).toBe(0);
    expect(document.querySelectorAll("style").length).toBe(0);

    fireEvent.click(screen.getByRole("button", { name: "Close new payment dialog" }));

    // Open verification drawer by clicking the payment row
    fireEvent.click(screen.getByText("Rs 100.00"));
    expect(screen.getByText("End-to-End Verification")).toBeTruthy();
    expect(container.querySelectorAll("[style]").length).toBe(0);
    expect(document.querySelectorAll("style").length).toBe(0);
  });

  it("switches the header logo between light and dark mode variants", async () => {
    vi.stubGlobal("EventSource", MockEventSource);
    stubActiveAuthSession();
    window.localStorage.setItem("rayspay-dashboard-theme", "light");
    render(<App />);

    const logo = await screen.findByAltText("Rayspay");
    expect(logo.getAttribute("src")).toContain("rayspay-logo-light");

    fireEvent.click(screen.getByRole("button", { name: "Switch to dark mode" }));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(screen.getByAltText("Rayspay").getAttribute("src")).toContain("rayspay-logo-dark");

    fireEvent.click(screen.getByRole("button", { name: "Switch to light mode" }));
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(screen.getByAltText("Rayspay").getAttribute("src")).toContain("rayspay-logo-light");
  });

  it("shows 'Balance unavailable' instead of zero or stale amount when balances fail", async () => {
    vi.stubGlobal("EventSource", MockEventSource);
    stubActiveAuthSession();
    render(<App />);
    await screen.findByRole("button", { name: /New payment/i });
    const es = MockEventSource.instances[0];

    act(() => {
      es.emit("balances", { merchantPaise: 9_800, currency: "INR", asOf: "t1", unavailable: false });
    });
    expect(screen.queryByText("Balance unavailable")).toBeNull();

    act(() => {
      es.emit("balances", { merchantPaise: null, currency: "INR", asOf: null, unavailable: true });
    });
    expect(screen.getByText("Balance unavailable")).toBeTruthy();
    expect(screen.getByTestId("merchant-balance").textContent).not.toContain("Rs 0.00");
    expect(screen.getByTestId("merchant-balance").textContent).not.toContain("Rs 98.00");

    act(() => {
      es.emit("balances", { merchantPaise: 19_600, currency: "INR", asOf: "t2", unavailable: false });
    });
    expect(screen.queryByText("Balance unavailable")).toBeNull();
  });

  it("renders Try demo landing page with pretend-money warning when demo meta tag is set", async () => {
    vi.stubGlobal("EventSource", MockEventSource);
    vi.stubGlobal("fetch", vi.fn(async (url) => {
      if (url === "/api/demo/session") {
        return {
          ok: true,
          text: async () => JSON.stringify({
            demoMode: true,
            active: false,
            limits: { sessionTtlMinutes: 30, maxPayments: 20, maxAmountRupees: 1000 }
          })
        };
      }
      return { ok: false, status: 404, text: async () => "{}" };
    }));

    const meta = document.createElement("meta");
    meta.setAttribute("name", "rayspay-demo-mode");
    meta.setAttribute("content", "true");
    document.head.appendChild(meta);

    try {
      const { container } = render(<App />);
      expect(screen.getByRole("button", { name: "Try demo" })).toBeTruthy();
      expect(screen.getAllByText(/Pretend money only/i).length).toBeGreaterThanOrEqual(2);
      expect(screen.getByText(/Never enter real card numbers/i)).toBeTruthy();
      expect(screen.getByText(/Ledger entries are permanent/i)).toBeTruthy();
      expect(MockEventSource.instances).toHaveLength(0);
      expect(container.querySelectorAll("[style]").length).toBe(0);
    } finally {
      meta.remove();
    }
  });

  it("hides signup tab when signupEnabled is false and shows it when true", async () => {
    vi.stubGlobal("EventSource", MockEventSource);
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      text: async () => JSON.stringify({ demoMode: false, active: false, signupEnabled: false })
    })));
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Sign in to Rayspay" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Sign up" })).toBeNull();
    expect(MockEventSource.instances).toHaveLength(0);

    cleanup();
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      text: async () => JSON.stringify({ demoMode: false, active: false, signupEnabled: true })
    })));
    render(<App />);
    const signupTab = await screen.findByRole("tab", { name: "Sign up" });
    fireEvent.click(signupTab);
    expect(screen.getByRole("heading", { name: "Create a merchant account" })).toBeTruthy();
    expect(screen.getByLabelText("Business name")).toBeTruthy();
  });
});
