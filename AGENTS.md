# AGENTS.md — LifeOS Dashboard 项目交接上下文

本文件用于帮助本地 AI Agent 快速接手项目，避免丢失前期设计共识与约束。

## 1. 项目概览
- **定位**：单用户个人 LifeOS 看板（Bento 自由拼图画布 + 点击卡片展开的全屏项目工作台）。
- **技术栈**：React 19 + TypeScript + Tailwind CSS v4 + Vite 8 + PWA；后端为 Cloudflare Workers（Static Assets + KV）+ Google Apps Script（读写 Google Sheets 与 Google Drive）。
- **线上地址**：`https://lifeos-dashboard.wangpz.workers.dev`
- **仓库**：`PengzhanWang/personaldashboard`（默认分支 `main`）
- **当前运行平台**：用户目前在 Windows 上本地开发，几个月后会换到 macOS。

## 2. 硬性约束
1. **严格 \$0 成本**：不引入收费服务或需要绑卡的功能（如 Cloudflare Access）。
2. **无外部 CDN**：生产环境 CSP 为 `default-src 'self'`，字体使用本地打包的 `@fontsource/montserrat`。
3. **数据向后兼容**：
   - `shared/schema.ts` 与 `gas/Code.gs` 中的 `TABLE_COLUMNS` 保持同步；同时 `gas/Code.gs` 已支持从 HMAC 签名的 Worker 请求动态接收 `schema` 自动建表/加列，因此一旦部署过动态版 `Code.gs`，后续仅增删表或列无需再手动重部署 Apps Script。
   - `CardFinish` 的 5 个 ID（`default | warm | sage | mist | ink`）保持不变。
4. **隐私规则**：只针对账号密码类卡片保留「默认隐藏内容（`layout_json.masked`）」功能；后续新功能不再考虑「公司模式」。
5. **沟通语言**：默认使用中文回复，保持简洁。
6. **自动部署与提交**：每次完成代码修改并验证通过后，默认自动执行 `npm run deploy`（直接发布到线上 Cloudflare Workers）并 `git commit` + `git push` 到 `main` 分支。

## 3. 视觉规范（Dunkirk Sea-Mist + Nolan/Gotham）
- 颜色 Token 定义在 `src/index.css`：
  - `--background: #ECF0F4`（海雾浅灰蓝）
  - `--foreground: #0F1E30`（深海墨）
  - `--muted-foreground: #5C6F84`
  - `--accent: #D94E28`（救生橙）
  - `--accent-2: #25548A`（北海蓝）
  - 圆角 `3px`，细边框 `1px solid var(--hairline)`。
- 字体工具类：`.nolan-display`（大写 0.22em 字距）、`.nolan-label`（0.14em）、`.nolan-title`（0.04em）。

## 4. 当前进度（截至最近提交）
- [x] Bento 自由拖拽 / 缩放 / 多画布 / 搜索(`Ctrl+K`) / 遮挡(`Alt+B`) / WebP 图片上传
- [x] Dunkirk Sea-Mist + Nolan/Gotham 视觉重设计
- [x] 账号密码卡片隐藏遮罩（`layout_json.masked`，30 秒及切页自动重隐藏，单行 `COPY` 只复制冒号后的值）
- [x] **项目工作台 · 第 1 阶段**：`Items` 表（`schema.ts` / `gas/Code.gs` / `worker` / `store.tsx`）+ 全屏工作台 `src/components/ProjectWorkspace.tsx`（4 套列模板、列重命名/增删/排序、看板拖拽、条目 CRUD、右侧项目笔记 ⇄ 条目详情栏）
- [x] **项目工作台 · 第 2 阶段**：Worker `POST /api/unfurl` 网页标题抓取 + `src/components/BatchAddModal.tsx`（批量粘贴链接并抓标题预览、拖入本地文件并记住按项目的本地文件夹前缀、单条添加）+ 工作台全局文件拖拽 + 列底部快加静默抓标题
- [x] **项目工作台 · 第 3 阶段**：画布卡片封面（`src/components/BentoCanvas.tsx`：进度条、资源类型胶囊、下一条待办预览）+ 手机端勾选清单（`src/components/MobileChecklist.tsx`：按列分组竖向清单、勾选移入完成并记住 `prev_column_id`、已完成组默认折叠、点标题开链接/复制路径、顶部快加）
- [x] **投资监控看板（基金 / 黄金 / 美股 / A股）**：`Holdings` 表（`schema.ts` / `gas/Code.gs` / `worker` / `store.tsx`）+ Worker `GET /api/quote` 实时行情与汇率 KV 缓存 + Cron 每日两次净值快照（`GET /api/nav`、`POST /api/nav/snapshot`）+ 画布卡片封面 `src/components/PortfolioCover.tsx` + 全屏投资工作台 `src/components/PortfolioWorkspace.tsx`（批量粘贴导入 `HoldingImportModal.tsx`、行内编辑数量/成本、手写 SVG 资产配置与净值曲线 `PortfolioCharts.tsx`、涨绿跌红/涨红跌绿切换、`hide_amounts` 隐藏金额开关、手机端只读持仓汇总）

## 5. 后续可选方向
- 如果后续希望将运行数据也迁到本地（如本地 Node 服务 + SQLite，点击本地文件直接用系统默认程序打开），数据结构已按本地优先设计，可直接复用 `shared/schema.ts` 和全部前端组件。
- 可选增强：账号密码类卡片的客户端 AES-GCM 加密。

## 6. 常用命令
```bash
npm run typecheck   # TypeScript 检查
npm run build       # 构建前端 dist/
npm run preview     # 本地构建并启动 wrangler dev（MockBackend）
npm run deploy      # 构建并部署到 Cloudflare Workers
```
