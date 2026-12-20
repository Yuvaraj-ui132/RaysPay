/**
 * Pure change-diffing tracker for SSE broadcasts.
 * Returns only events whose state changed since the last snapshot.
 */
export function createDiffTracker() {
  const paymentStatuses = new Map();
  let lastBalancesKey = null;
  const seenWebhookIds = new Set();

  function diffPayments(payments) {
    const changed = [];
    for (const p of payments) {
      const prev = paymentStatuses.get(p.id);
      if (prev !== p.status) {
        paymentStatuses.set(p.id, p.status);
        changed.push({
          event: "payment_status",
          data: {
            id: p.id,
            status: p.status,
            amountPaise: p.amountPaise,
            currency: p.currency,
            merchantReference: p.merchantReference ?? null,
            createdAt: p.createdAt
          }
        });
      }
    }
    return changed;
  }

  function diffBalances(balances) {
    const key = `${balances.clearingPaise}:${balances.merchantPaise}:${balances.feesPaise}`;
    if (key === lastBalancesKey) {
      return [];
    }
    lastBalancesKey = key;
    return [
      {
        event: "balances",
        data: {
          clearingPaise: balances.clearingPaise,
          merchantPaise: balances.merchantPaise,
          feesPaise: balances.feesPaise
        }
      }
    ];
  }

  function diffWebhooks(webhooks) {
    const fresh = [];
    for (const w of webhooks) {
      if (!w?.eventId || seenWebhookIds.has(w.eventId)) {
        continue;
      }
      seenWebhookIds.add(w.eventId);
      // Bound in-memory seen set
      if (seenWebhookIds.size > 5000) {
        const oldest = seenWebhookIds.values().next().value;
        seenWebhookIds.delete(oldest);
      }
      fresh.push({
        event: "webhook_received",
        data: {
          eventId: w.eventId,
          eventType: w.eventType,
          paymentId: w.payload?.paymentId ?? null,
          signatureVerified: Boolean(w.signatureVerified),
          receivedAt: w.receivedAt
        }
      });
    }
    return fresh;
  }

  function diffSnapshot({ payments = [], balances = null, webhooks = [] }) {
    const events = [];
    events.push(...diffPayments(payments));
    if (balances) {
      events.push(...diffBalances(balances));
    }
    events.push(...diffWebhooks(webhooks));
    return events;
  }

  return { diffSnapshot };
}
