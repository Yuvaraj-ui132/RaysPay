# Gateway Service (`services/gateway`)

API gateway, webhook ingestion, and outbound webhook delivery service (planned: **Node 20**, **Express 5**, **MongoDB**, **Redis**), adapted from [hookmend](https://github.com/Yuvaraj-ui132/hookmend).

> **TEST MODE ONLY — FAKE MONEY.** Accepts only synthetic test payment requests and emits simulated webhook events.

This directory will hold request routing, signature verification, rate limiting, and async webhook retry queues.
