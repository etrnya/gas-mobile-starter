# 📱 gas-mobile-starter

🌐 **Languages**: [繁體中文](README.md) | **English** | [日本語](README_JA.md) | [简体中文](README_ZH-CN.md)

> **A \$0-hosting, never-sleeping, QR-ready Mobile-First starter kit powered by Google Apps Script, Google Sheets, and Google Drive — with zero-dependency offline Node.js testing.**

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Tests](https://img.shields.io/badge/Tests-Node.js_Zero--Dependency-brightgreen.svg)](#local-offline-testing)
[![Reference App](https://img.shields.io/badge/Reference_App-LabStock--WMS-0f766e.svg)](https://github.com/etrnya/LabStock-WMS)

---

## 🌱 Origin & Why This Project?

This starter kit was distilled from our real-world production warehouse app, **[LabStock-WMS](https://github.com/etrnya/LabStock-WMS)** (a QR-code mobile inventory system for laboratories and facilities).

Deploying `LabStock-WMS` in the field proved how remarkably effective the **Google Sheets (DB) + Google Apps Script (Serverless Backend) + Zero-Build Mobile SPA** stack is:
* **\$0 Server Cost & Always Awake**: No VPS to maintain, and no free-tier cloud database auto-pausing after days of inactivity and locking out your team.
* **Scan-and-Go Mobile UX**: Print one QR code on the wall and field staff can operate immediately from their phone browsers, while managers inspect and export live data directly in Google Sheets.

However, most open-source GAS examples put everything in a single `Code.gs` file — missing concurrency locks, idempotency protection, consumer `@gmail.com` access control, XSS hardening, automated tests, and safeguards against the notorious `google.script.run` `Date`-serialization-to-`null` bug.

`gas-mobile-starter` extracts the battle-tested architecture from **[LabStock-WMS](https://github.com/etrnya/LabStock-WMS)** and adds two high-demand reusable building blocks: **Google Drive mobile photo upload & safe preview** (inspired by [smileham/Google-Apps-Script-Expenses](https://github.com/smileham/Google-Apps-Script-Expenses)) and **scheduled daily email alerts (`Trigger + MailApp`)**, enabling you to spin up new mobile internal tools in **30 minutes**.

---

## 🏗️ Architecture Overview

```text
📱 Mobile Browser (QR Code -> Zero-CDN / Zero-innerHTML SPA)
   └─ Index.html + CSS.html + Components.html + JavaScript.html (with <canvas> photo compression)
        │  callApi(): Promise wrapper over google.script.run with auth metadata & UUID Request_ID
        ▼
⚙️ GAS Backend (Strict DDD, dual-compatible with GAS V8 & local Node.js tests)
   ├─ Presentation: src/Code.gs (doGet router, okResponse/handleApiError, trigger installer)
   ├─ Auth:         src/auth/AuthService.gs (self-registration + ADMIN_PIN dual verification)
   ├─ Services:     src/services/RecordService.gs & AlertService.gs (pure business logic)
   └─ Repositories: src/repositories/SheetStore.gs / DriveMediaStore.gs / MailNotifier.gs
        │                                                    ▲
        ▼                                                    │ (Injected Mocks in npm test)
📊 Google Sheets + Google Drive + MailApp             🧪 Node.js (zero-dependency node --test)
```

---

## 🧱 5 Built-in Reusable Building Blocks

1. **Google Sheets DDD Store & Safeguards ([SheetStore.gs](src/repositories/SheetStore.gs) / [Response.gs](src/utils/Response.gs))**
   - `LockService` mutex, UUID `Request_ID` idempotency guard, and append-only `AuditLogs`.
   - **Dual-layer `Date` sanitizer**: Converts Sheet `Date` instances to `Asia/Taipei` ISO strings so `google.script.run` never silently returns `null`.
   - One-click `setupStarterDatabase()`, non-destructive `migrateStarterSchema()`, and `applySheetDropdowns()`.
2. **Consumer `@gmail.com` Dual-Factor Auth ([AuthService.gs](src/auth/AuthService.gs))**
   - Solves GAS hiding `Session.getActiveUser().getEmail()` for non-owner consumer Gmail users.
   - Standard `USER`s self-register once (`localStorage`, disabled accounts cannot self-reactivate); `ADMIN` actions require either server-verified owner Session or `Users.Role=ADMIN` + `Settings.ADMIN_PIN` (`sessionStorage`, auto-locks when tab closes).
3. **Google Drive Photo Upload & Safe Preview ([DriveMediaStore.gs](src/repositories/DriveMediaStore.gs))**
   - Client-side `<canvas>` auto-resizes camera photos (1200px max edge JPEG); server validates MIME whitelist (`JPEG`/`PNG`/`WEBP`) and 3 MB cap before saving to Drive.
   - Serves photos back via `getMediaDataUrl(fileId)` as Data URLs, avoiding Drive permission / third-party cookie broken `<img>` issues on mobile.
4. **Scheduled Expiry & Anomaly Alerts ([AlertService.gs](src/services/AlertService.gs) / [MailNotifier.gs](src/repositories/MailNotifier.gs))**
   - Scans overdue, expiring-soon (`ALERT_DAYS_BEFORE`), and `ALERT`-flagged items; stays silent when clean.
   - Includes a mobile admin `dryRun` preview and one-click `installDailyAlertTrigger()`.
5. **Zero-Build Mobile SPA + Zero-Dependency Offline Tests**
   - Pure HTML5/CSS3/Vanilla JS, zero external CDNs, zero `innerHTML` (strict DOM API XSS defense).
   - Fully decoupled services tested locally without internet via `npm test`.

---

## 🎯 What Can You Build With It?

* **Reference Production App**: [LabStock-WMS](https://github.com/etrnya/LabStock-WMS) (QR-based Lab & Warehouse Consumables WMS)
* **Laboratory Compliance**: Reference standard / reagent lot & expiry tracker (30-day email alerts), instrument booking & daily QC checklists
* **Field Maintenance (CMMS Lite)**: QR-code HVAC / electrical / fire-safety inspection & photo-attached repair ticketing
* **Office & Operations**: Asset / key / equipment check-in & check-out, receipt-photo petty cash expense approval

---

## 🚀 Quick Start

### Local Offline Testing
Requires Node.js v20+ (zero external npm packages):
```bash
npm test
```

### Deploy to Google Apps Script
See [DEVELOPMENT_GUIDE.md](DEVELOPMENT_GUIDE.md) and [GLOSSARY.md](GLOSSARY.md) for the 5-minute `clasp` deployment walkthrough and 30-minute derivation guide.

---

## 📄 Copyright & License

* **Copyright © 2026 `etrnya`**
* Licensed under the **[Apache License 2.0](LICENSE)**. See [LICENSE](LICENSE) and [NOTICE](NOTICE) for details.
