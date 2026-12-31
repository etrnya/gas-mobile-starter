# 📱 gas-mobile-starter

🌐 **语言切换 / Languages**: [繁體中文](README.md) | [English](README_EN.md) | [日本語](README_JA.md) | **简体中文**

> **\$0 服务器费用、永不休眠、手机扫二维码即用、支持本地离线自动化测试的 Google Apps Script + Google Sheets + Google Drive 开源通用骨架。**

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Tests](https://img.shields.io/badge/Tests-Node.js_Zero--Dependency-brightgreen.svg)](#本地离线测试)
[![Reference App](https://img.shields.io/badge/Reference_App-LabStock--WMS-0f766e.svg)](https://github.com/etrnya/LabStock-WMS)

---

## 🌱 开发缘由 (Why This Project?)

本项目源于作者在开发实战仓储系统 **[LabStock-WMS](https://github.com/etrnya/LabStock-WMS)**（实验室／机关仓库耗材管理系统）后的架构提炼。

在将 `LabStock-WMS` 投入现场使用后，我们发现「**Google Sheets 做数据库 ＋ Google Apps Script 做无服务器后端 ＋ 零构建移动端 SPA**」具备极高的实战价值：
* **零主机费用且永不休眠**：无需租用云服务器，也没有免费云端数据库因闲置一段时间自动暂停（Pause）导致同事无法打开的烦恼。
* **手机扫码免装 App**：墙上贴一张二维码即可让现场人员用手机浏览器操作，主管与行政人员则直接通过熟悉的 Google Sheets 查账、筛选和导出报表。

然而，调研 GitHub 上大量 GAS 示例后发现，多数项目将逻辑堆在单一 `Code.gs` 中，缺少并发锁、幂等防重、个人 `@gmail.com` 部署权限防线、XSS 防护与自动化测试，也常踩中 `google.script.run` 返回 `Date` 对象时静默变为 `null` 的经典陷阱。

因此，我们将 **[LabStock-WMS](https://github.com/etrnya/LabStock-WMS)** 经过实战验证的核心骨架抽离出来，并内置了两块高频通用积木——**Google Drive 手机拍照上传与安全预览**（启发自 [smileham/Google-Apps-Script-Expenses](https://github.com/smileham/Google-Apps-Script-Expenses)）以及 **每日定时邮件告警（Trigger + MailApp）**，让你能在 **30 分钟内快速派生新移动应用**。

---

## 🧱 内置 5 大核心积木

1. **Google Sheets DDD 存储与防错层 ([SheetStore.gs](src/repositories/SheetStore.gs) / [Response.gs](src/utils/Response.gs))**
   - `LockService` 并发互斥锁、`Request_ID` UUID 幂等防重、仅追加的 `AuditLogs` 审计日志。
   - **双层 `Date` 序列化净化**：自动将 `Date` 格式化为 ISO 字符串，根治 `google.script.run` 静默返回 `null` 问题。
   - 一键初始化 `setupStarterDatabase()`、无损补列 `migrateStarterSchema()` 与自动下拉菜单 `applySheetDropdowns()`。
2. **个人 `@gmail.com` 双层身份验证 ([AuthService.gs](src/auth/AuthService.gs))**
   - 普通用户 (`USER`) 首次扫码自助登记（写入 `localStorage`，禁止重启已停用账号）。
   - 管理员 (`ADMIN`) 需通过服务端 Session 或「`Users.Role=ADMIN` ＋ `Settings.ADMIN_PIN`」双重校验（`sessionStorage` 关闭页面自动上锁）。
3. **Google Drive 手机拍照上传与安全预览 ([DriveMediaStore.gs](src/repositories/DriveMediaStore.gs))**
   - 前端 `<canvas>` 自动等比压缩拍照图片（最长边 1200px JPEG），后端校验 MIME 白名单与大小上限（3 MB）后写入 Drive 目录。
   - 通过 `getMediaDataUrl(fileId)` 返回 Data URL，彻底避开 Drive 权限与第三方 Cookie 导致的手机 `<img>` 裂图问题。
4. **定时到期与异常告警 ([AlertService.gs](src/services/AlertService.gs) / [MailNotifier.gs](src/repositories/MailNotifier.gs))**
   - 自动分类「已逾期」、「N 天内即将到期」与 `ALERT` 异常项，无告警时不打扰；支持后台 `dryRun` 试跑预览与一键安装每日触发器 `installDailyAlertTrigger()`。
5. **零构建移动端 SPA ＋ 零依赖 Node.js 离线测试**
   - 零外部 CDN、零 `innerHTML`（全 DOM API 防 XSS）；服务层与 GAS 平台完全解耦，离线即可运行全套 `npm test`。

---

## 🎯 适用派生场景

* **实战参考项目**：[LabStock-WMS](https://github.com/etrnya/LabStock-WMS)（实验室／仓库扫码耗材管理系统）
* **实验室合规**：标准品／试剂批号与效期管理（提前 30 天邮件预警）、仪器预约与日常点检
* **现场运维（CMMS Lite）**：空调／配电箱／消防设备扫码巡检打卡与拍照报修工单
* **行政与资产**：公物／钥匙／测试机扫码借还、手机拍票据零用金报销审批

---

## 🚀 快速开始

### 本地离线测试
需要 Node.js v20+（零第三方依赖）：
```bash
npm test
```

部署步骤与派生指南请参见 [DEVELOPMENT_GUIDE.md](DEVELOPMENT_GUIDE.md) 和 [GLOSSARY.md](GLOSSARY.md)。

---

## 📄 著作权与开源许可 (Copyright & License)

* **Copyright © 2026 `etrnya`**
* 本项目采用 **[Apache License 2.0](LICENSE)** 协议开源，详见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)。
