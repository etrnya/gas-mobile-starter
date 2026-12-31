# 📱 gas-mobile-starter

🌐 **语言切换 / Languages**: [繁體中文](README.md) | [English](README_EN.md) | [日本語](README_JA.md) | **简体中文**

> **\$0 服务器费用、永不休眠、手机扫二维码即用、通过安全强化与可靠性工程验证（25 / 25 离线测试 PASS）的 Google Apps Script + Google Sheets + Google Drive 开源通用骨架。**

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Tests](https://img.shields.io/badge/Node.js_Tests-25%2F25_PASS-brightgreen.svg)](#本地离线测试)
[![Reference App](https://img.shields.io/badge/Reference_App-LabStock--WMS-0f766e.svg)](https://github.com/etrnya/LabStock-WMS)

---

## 🌱 开发缘由 (Why This Project?)

本项目源于实战仓储系统 **[LabStock-WMS](https://github.com/etrnya/LabStock-WMS)** 的架构提炼，内置 **Google Drive 手机拍照上传与安全预览**（启发自 [smileham/Google-Apps-Script-Expenses](https://github.com/smileham/Google-Apps-Script-Expenses)）与 **每日定时邮件告警（Trigger + MailApp）**，并经多轮外部安全与可靠性工程复审升级至 `v1.1.0`，成为可直接复用的安全底座。

---

## 🛡️ `v1.1.0` 安全与可靠性防线（Phase 1 & Phase 2 完成）

1. **GAS 私有函数隔离 (`SEC-004`)**：所有初始化、迁移、定时任务、解锁与模板辅助函数均采用下划线结尾 `*_()`，以静态白名单测试杜绝前端越权调用。
2. **双模式认证＋共用服务端授权 (`SEC-001`)**：移除对 `_clientEmail` 与 `localStorage` 的信任；支持 `WorkspaceAuthProvider` 与 `CredentialAuthProvider`（CSPRNG 高熵访问码 ➔ 8 小时 HMAC-SHA256 `SessionToken`，仅存 `sessionStorage`）；Token 角色与数据库角色不一致时立即拒绝旧 Token 要求重登。
3. **Drive 媒体防越权与默认拒绝授权 (`SEC-002`)**：`getMediaDataUrl` 仅接收 `{ recordId }`，经 Deny-by-default `canReadRecord()` 授权后核验 Drive 父目录归属 `MEDIA_FOLDER_ID`。
4. **CSPRNG 高熵凭证、递增锁定与防 DoS (`SEC-003` & `SEC-005`)**：移出表格明文密钥至 `PropertiesService`，强制 ≥ 24 bytes 高熵随机凭证，连续 5 次失败递增锁定（5m ➔ 15m ➔ 60m ➔ 人工解锁，锁定期间重发不延长且不拖垮全局限流），自助注册默认关闭（`ALLOW_SELF_REGISTRATION=FALSE`）。
5. **分段 `ScriptLock`、`Fencing_Token` 与无碰撞 Canonical Serializer (`REL-001`..`REL-004`)**：Drive I/O 移出全局锁、终态不可重认领、严格 4 条件租约、`Audit_Event_ID` 去重、类型封装 `[typeTag, val]` UTF-8 SHA-256 `Payload_Hash`、版本化幂等迁移与 Fail-Closed 孤儿对账 `reconcileOrphanMedia_()`。

> ⚠️ **验证状态诚实声明**：当前 **25 / 25 本地 Node.js 测试全数 PASS**；部署生产前请在独立 GAS Staging 环境完成真机实测（`Session`、私有 Trigger、`DriveApp` 权限与手机拍照上传）。

---

## 🚀 快速开始

```bash
npm test
```

详细部署与 CSPRNG 凭证签发步骤请见 [DEVELOPMENT_GUIDE.md](DEVELOPMENT_GUIDE.md) 与 [GLOSSARY.md](GLOSSARY.md)。

---

## 📄 著作权与开源许可

* **Copyright © 2026 `etrnya`** — **[Apache License 2.0](LICENSE)**（详见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)）
