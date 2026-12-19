package com.rayspay.payments.common;

import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties(prefix = "payments")
public class PaymentsProperties {

    private long maxAmountPaise = 10_000_000L;
    private int maxBodyBytes = 16_384;
    private int trustProxyHops = 0;
    private RateLimit rateLimit = new RateLimit();
    private Idempotency idempotency = new Idempotency();

    public long getMaxAmountPaise() {
        return maxAmountPaise;
    }

    public void setMaxAmountPaise(long maxAmountPaise) {
        this.maxAmountPaise = maxAmountPaise;
    }

    public int getMaxBodyBytes() {
        return maxBodyBytes;
    }

    public void setMaxBodyBytes(int maxBodyBytes) {
        this.maxBodyBytes = maxBodyBytes;
    }

    public int getTrustProxyHops() {
        return trustProxyHops;
    }

    public void setTrustProxyHops(int trustProxyHops) {
        this.trustProxyHops = trustProxyHops;
    }

    public RateLimit getRateLimit() {
        return rateLimit;
    }

    public void setRateLimit(RateLimit rateLimit) {
        this.rateLimit = rateLimit;
    }

    public Idempotency getIdempotency() {
        return idempotency;
    }

    public void setIdempotency(Idempotency idempotency) {
        this.idempotency = idempotency;
    }

    public static class RateLimit {
        private int ipPerMinute = 300;
        private int keyPerMinute = 60;
        private int maxBuckets = 10_000;

        public int getIpPerMinute() {
            return ipPerMinute;
        }

        public void setIpPerMinute(int ipPerMinute) {
            this.ipPerMinute = ipPerMinute;
        }

        public int getKeyPerMinute() {
            return keyPerMinute;
        }

        public void setKeyPerMinute(int keyPerMinute) {
            this.keyPerMinute = keyPerMinute;
        }

        public int getMaxBuckets() {
            return maxBuckets;
        }

        public void setMaxBuckets(int maxBuckets) {
            this.maxBuckets = maxBuckets;
        }
    }

    public static class Idempotency {
        private long ttlHours = 24;
        private boolean cleanupEnabled = true;
        private int cleanupBatchSize = 500;
        private long cleanupIntervalMs = 300_000L;

        public long getTtlHours() {
            return ttlHours;
        }

        public void setTtlHours(long ttlHours) {
            this.ttlHours = ttlHours;
        }

        public boolean isCleanupEnabled() {
            return cleanupEnabled;
        }

        public void setCleanupEnabled(boolean cleanupEnabled) {
            this.cleanupEnabled = cleanupEnabled;
        }

        public int getCleanupBatchSize() {
            return cleanupBatchSize;
        }

        public void setCleanupBatchSize(int cleanupBatchSize) {
            this.cleanupBatchSize = cleanupBatchSize;
        }

        public long getCleanupIntervalMs() {
            return cleanupIntervalMs;
        }

        public void setCleanupIntervalMs(long cleanupIntervalMs) {
            this.cleanupIntervalMs = cleanupIntervalMs;
        }
    }
}
