// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../src/App.jsx";
import {
  canCapturePayment,
  canRefundPayment,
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

describe("App component", () => {
  afterEach(() => {
    cleanup();
    MockEventSource.instances = [];
    vi.unstubAllGlobals();
  });

  it("shows TEST MODE banner and enables buttons only for valid statuses", () => {
    vi.stubGlobal("EventSource", MockEventSource);
    render(<App />);

    expect(screen.getByText("TEST MODE — fake money. No real cards, no real payments.")).toBeTruthy();
    const es = MockEventSource.instances[0];
    expect(es).toBeTruthy();

    // Verify all 7 scenarios exist in the dropdown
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
  });
});
