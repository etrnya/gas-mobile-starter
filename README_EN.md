# 📱 gas-mobile-starter

🌐 **Languages**: [繁體中文](README.md) | **English** | [日本語](README_JA.md) | [简体中文](README_ZH-CN.md)

> **A \$0-hosting, never-sleeping, QR-ready Mobile-First starter kit powered by Google Apps Script, Google Sheets, and Google Drive — security-hardened and reliability-tested (25 / 25 zero-dependency Node.js tests PASS).**

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Tests](https://img.shields.io/badge/Node.js_Tests-25%2F25_PASS-brightgreen.svg)](#local-offline-testing)
[![Reference App](https://img.shields.io/badge/Reference_App-LabStock--WMS-0f766e.svg)](https://github.com/etrnya/LabStock-WMS)

---

## 🌱 Origin & Why This Project?

This starter kit was distilled from our real-world warehouse system, **[LabStock-WMS](https://github.com/etrnya/LabStock-WMS)** (a QR-code mobile inventory system for laboratories and facilities), and extended with **Google Drive mobile photo upload & safe preview** (inspired by [smileham/Google-Apps-Script-Expenses](https://github.com/smileham/Google-Apps-Script-Expenses)) and **scheduled daily email alerts (`Trigger + MailApp`)**.

Following multi-round engineering security & reliability audits, `v1.1.0` closes the critical security and consistency gaps commonly missed in GAS templates while preserving zero-build, zero-dependency simplicity.

---

## 🛡️ `v1.1.0` Security & Reliability Hardening (Phase 1 & Phase 2 Complete)

1. **GAS Top-Level Function Isolation (`SEC-004`)**: All internal initializer, migration, trigger, unlock, and template helper functions use trailing-underscore private names (`*_()`), enforced by a full-repo static whitelist (`TEST-006`/`TEST-007A`).
2. **Dual AuthProviders & Shared Server-Side Authorization (`SEC-001`)**:
   - Eliminates untrusted `_clientEmail` / `localStorage` identity; supports `WorkspaceAuthProvider` (server Session + `ALLOWED_DOMAIN`) and `CredentialAuthProvider` (CSPRNG high-entropy access code ➔ 8-hour HMAC-SHA256 `SessionToken` stored only in `sessionStorage`).
   - Every protected API reads live `Users.Status`, `Users.Role`, and `Users.Token_Version`; **any Token-role vs DB-role mismatch (`ADMIN->USER` or `USER->ADMIN`) immediately rejects the old token and requires re-authentication**.
3. **Record-Bound Drive Media & Deny-by-default Authz (`SEC-002`)**:
   - `getMediaDataUrl` strictly accepts `{ recordId }` only (never client-supplied `fileId`), enforces Deny-by-default `canReadRecord()`, looks up `Records.Photo_File_ID`, and verifies Drive parent folder ownership (`Settings.MEDIA_FOLDER_ID`).
4. **CSPRNG Credentials, Progressive Lockout & Anti-DoS Rate Limiting (`SEC-003` & `SEC-005`)**:
   - No plaintext secrets in Sheets; hashes, server pepper, and lockout state live in `PropertiesService`. Enforces ≥ 24-byte CSPRNG credentials, 5-strike progressive lockout (5m ➔ 15m ➔ 60m ➔ manual unlock) with **no lockout extension while locked**, separate global rate limit, and default-closed self-registration (`ALLOW_SELF_REGISTRATION=FALSE`).
5. **Cross-Service Reliability Engine & Collision-Free Canonical Serializer (`REL-001`..`REL-004`)**:
   - Segmented short-held `ScriptLock` (Drive I/O runs outside global lock), terminal state protection, strict 4-condition lease + monotonic `Fencing_Token`, no duplicate Drive re-uploads on search index delay, `Audit_Event_ID` deduplication, type-tagged `[typeTag, val]` UTF-8 SHA-256 `Payload_Hash`, versioned idempotent schema migrations, and fail-closed `reconcileOrphanMedia_()`.

> ⚠️ **Trust Boundary & Verification Notice**:
> * `PropertiesService` is not an HSM; GAS Script Editors and Spreadsheet owners are trusted principals. `sessionStorage` reduces persistence risk only and does not prevent same-origin XSS (paired with full DOM XSS sink static checks).
> * **25 / 25 offline Node.js tests PASS**; before production rollout, run staging integration checks in a real GAS deployment (`Session`, private triggers, `DriveApp` folder checks, mobile camera upload).

---

## 🚀 Quick Start

### Local Offline Testing
Requires Node.js v20+ (zero external packages):
```bash
npm test
```

See [DEVELOPMENT_GUIDE.md](DEVELOPMENT_GUIDE.md) and [GLOSSARY.md](GLOSSARY.md) for the `v1.1.0` deployment walkthrough, CSPRNG credential provisioning, and 30-minute derivation guide.

---

## 📄 Copyright & License

* **Copyright © 2026 `etrnya`**
* Licensed under the **[Apache License 2.0](LICENSE)**. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
