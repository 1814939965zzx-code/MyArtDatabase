# 构建与部署

生产入口是 `app/server/index.js`，生产页面来自未提交 Git 的 `app/dist/`。生产环境**不会自动写入示例数据**（仅 `--dev` 或 `SEED_DEMO=1` 时写入）。

日常运维只需要三条命令：

```bash
sudo ./scripts/setup-server.sh          # 首次初始化（只执行一次）
./scripts/deploy.sh                     # 日常一键部署（服务器上唯一部署命令）
./scripts/check-production.sh           # 只读生产检查（可选，随时可跑）
```

## 首次初始化：`sudo ./scripts/setup-server.sh`（只执行一次）

负责：

- 创建非 root 服务用户 `artdatabase`；
- 把持久化数据固定到 `/var/lib/artdatabase/`（`app.db` + `media/`）；
- 探测旧数据库：`<repo>/app/data/app.db`、`<repo>/data/app.db`、`/var/lib/artdatabase/app.db`；
  - **多个数据库同时存在时停止**，绝不自动猜测；
  - 先停止同名旧服务，使用 SQLite Online Backup API 生成一致性备份；
  - 将备份复制到生产目录，旧数据库与旧媒体目录原地保留，便于回退；
- 以仓库所有者身份安全安装依赖、类型检查、测试和首次构建（与日常部署共用安装器）；
- 写入 `/etc/artdatabase/env`（`PORT`/`DB_PATH`/`STORE_ROOT`/`SERVICE_NAME`/`RUN_USER`）；
- 生成 systemd unit（`User=artdatabase`，`EnvironmentFile=/etc/artdatabase/env`）；
- 显式重启并验证服务用户、代码入口、API、数据库和媒体文件。

**未发现旧库时不创建空库**，必须明确执行：

```bash
sudo INIT_EMPTY_DB=1 ./scripts/setup-server.sh
```

想先预览操作可以加 `--dry-run`（无需 root）。setup 本身已完成首次构建，成功后可直接访问服务；全新空库请先在界面创建第一个项目，之后日常更新只需 `./scripts/deploy.sh`。

### 首次访问：初始化管理员账号

账号系统启用后，服务启动且数据库没有任何用户时，访问页面会进入“初始化管理员账号”引导页，需创建管理员（用户名 + 密码，密码至少 8 位）。只有管理员能在“成员管理”面板创建、停用、重置密码或删除成员；全部业务接口（含素材图片）都需要登录，未登录接口返回 401，部署脚本使用公开的 `GET /api/health` 做健康检查。

## 日常部署：`./scripts/deploy.sh`

脚本自己读取 `/etc/artdatabase/env` 和仓库位置，无需手动传参。流程：

```text
数据预检（数据库与媒体均在仓库外 / SQLite quick_check / 非空库非示例库 / 无 SEED_DEMO / 服务用户可读写 / 每个本地素材文件存在 / 非 root 运行 / 工作区干净）
  ↓
git fetch + fast-forward（本地有未提交修改、分支不对或无法 ff 则停止）
  ↓
依赖检查（依赖声明 / 锁文件 / Node 运行时未变且依赖完整时跳过安装；否则临时目录安装、验证后替换）
  ↓
typecheck + test + build
  ↓
重启 systemd
  ↓
后检（systemd 运行当前代码入口 / 首页与 API 有效 JSON / 项目与素材数与部署前一致 / 页面资源哈希对应当次构建）
  ↓
输出“部署成功”
```

**任何一项异常都以非零退出并输出恢复指引**，不会出现“有警告但仍成功”。服务器无需先手动 `git pull`。

依赖安装由 `scripts/install-deps.mjs` 统一处理：

- 修改 `test`、`build` 等应用命令不会触发重装；依赖声明、安装钩子、锁文件、Node 版本、操作系统/架构或项目 `.npmrc` 变化时才重装。每次还会检查依赖树、加载 sharp 并执行 `ffmpeg -version`，缺失或损坏时自动重装。
- `npm ci` 在仓库 `tmp/` 下的临时目录执行，包含构建所需的开发依赖。安装及验证成功后才替换 `app/node_modules`，失败保留原依赖和成功记录，并停止部署，不重启服务。安装期间会显示 postinstall 输出，不设置安装总时长限制。
- 已验证且版本/平台一致的 ffmpeg 二进制会缓存到 `tmp/ffmpeg-cache/`，安装时复用，避免反复从 GitHub 下载；首次安装、版本变更或没有有效缓存时仍需要下载。已经被旧流程删除的二进制无法凭空恢复。
- 成功记录保存在 `tmp/installed-deps.sha256`。升级流程时自动识别旧记录（当前 Node、锁文件与最近 30 次清单历史匹配且依赖检查通过），避免仅修改测试命令导致重装。记录缺失或无法确认时执行安全安装。

临时安装和依赖切换需要额外磁盘空间；保留 `tmp/ffmpeg-cache/` 可减少后续安装耗时。

从旧版部署流程首次升级到本流程时，在仓库目录先执行 `git pull --ff-only`，再运行 `./scripts/deploy.sh`。已经启动的旧 shell 脚本不会因拉取新文件而自动切换安装逻辑；本次升级后日常部署仍只需一条命令。

## 生产检查：`./scripts/check-production.sh`

只读：不拉代码、不构建、不重启。执行与部署相同的预检与后检（另校验 API 项目数与数据库一致），适合巡检或部署后复核。

## 配置

| 位置 | 说明 |
| --- | --- |
| `/etc/artdatabase/env` | 生产配置，由 `setup-server.sh` 生成（`PORT`/`DB_PATH`/`STORE_ROOT`/`SERVICE_NAME`/`RUN_USER`），勿手改 |
| `/var/lib/artdatabase/` | 生产数据：`app.db` + `media/` + `backups/`，属主 `artdatabase` |
| `/etc/systemd/system/artdatabase.service` | systemd unit，由 `setup-server.sh` 生成 |

端口默认 `3000`，可在初始化时指定：`sudo ./scripts/setup-server.sh --port=8080`。

### AI 打标服务（可选）

单图“AI 打标”通过 OpenAI 兼容接口调用外部视觉大模型，模型不内置。两种配置方式：

1. **界面配置（推荐）**：以管理员登录后，“全部素材 → 标签管理”面板内的“AI 服务配置”填写接口地址、API key 与模型名并保存。key 写入服务端配置文件、页面只显示尾号掩码，提供“测试连接”按钮。普通成员看不到该入口。
2. **环境变量**：`AI_BASE_URL` / `AI_API_KEY` / `AI_MODEL`，逐项优先于界面配置。

| 变量 | 说明 |
| --- | --- |
| `AI_BASE_URL` | 兼容接口根地址，如 `https://dashscope.aliyuncs.com/compatible-mode/v1` |
| `AI_API_KEY` | API key，仅存服务端，前端不回显 |
| `AI_MODEL` | 模型名，如 `qwen-vl-plus` |
| `AI_CONFIG_PATH` | 配置文件路径；默认**与数据库同目录**（`DB_PATH` 所在目录下的 `ai-config.json`，开发为 `app/data/ai-config.json`，生产为 `/var/lib/artdatabase/ai-config.json`），该文件已被 Git 忽略 |

生产环境通常无需配置 `AI_CONFIG_PATH`：界面保存的配置会自动落到 `/var/lib/artdatabase/`（服务用户可写）。若坚持用环境变量，把 `AI_BASE_URL` / `AI_API_KEY` / `AI_MODEL` 写入 `/etc/artdatabase/env`（systemd `EnvironmentFile` 自动加载）并 `sudo systemctl restart artdatabase`。未配置时点击“AI 打标”会得到明确错误提示，不影响其他功能。

> 注意：打标会把图片（压缩到长边 ≤1024）上传到所配置的第三方 AI 服务，开启前请确认素材保密要求；敏感素材不要执行 AI 打标。

### 视频转码（内置）

视频素材上传后由服务端异步统一转码为低码率 H.264 MP4（最长边 ≤1280、码率上限 2Mbps）。转码依赖 **`ffmpeg-static`**（npm 依赖，自带静态二进制），首次安装由 `npm ci` 完成（日常部署依赖未变化时会跳过 `npm ci`，见上文），**无需在服务器系统层面安装 ffmpeg**；`deploy.sh` 的预检/构建流程不变。

- 转码队列在单进程内单并发串行执行，不阻塞上传请求；
- 转码成功且数据库切换到转码产物后才删除原文件；失败保留原文件，详情页可“重新转码”；
- 转码产物通过 `/api/media` 以 HTTP Range（206）流式提供，浏览器原生播放。

## 数据备份与导入（P0～P5，发布前仍需P6演练）

管理员菜单“数据备份与恢复”可选全部或项目（含归档）导出；服务端打包时全站维护，完成后恢复使用再下载。导入先上传并校验，对比后选择覆盖/副本/跳过；覆盖前自动保存备份。空实例先创建管理员，导入不会恢复来源账号或公告。

- 默认任务目录为数据库同目录`backup-jobs/`，生产通常为`/var/lib/artdatabase/backup-jobs/`，必须由服务用户可写。可用`BACKUP_JOBS_DIR`调整；`BACKUP_JOB_RETENTION_DAYS`默认7天，`BACKUP_DISK_RESERVE_BYTES`默认1GiB。启动清理安全的过期任务；长时间不重启时管理员可清理已结束任务。自动备份与临时文件同样占空间，应及时下载保留。
- 任务目录和素材目录均需充足空间；源库多副本、ZIP、解压与覆盖前备份会同时占空间。ZIP64不等于容量已验收；当前清单最多16MiB/100万条目，正式全库若超出需先扩展验证，不能静默截断。P6须测实际全库、磁盘不足、Linux重启和多浏览器。
- 必须同步发布网页、后端及扩展0.1.5安装包。所有普通业务写入要求数据代次；旧网页刷新，旧扩展更新并重新加载，导入后旧采集面板重新采集。不要绕过缺失代次校验。
- 临时实例演练：创建管理员 → 上传备份 → 核对项目/素材/Page/画板 → 新建副本导入 → 检查缩略图、视频与坐标 → 再演练覆盖及下载覆盖前备份。确认原账号/公告未变、回收站不自动恢复。不要直接在生产做首次演练。
- 中断后重启服务会按任务日志与库内提交标记自动收尾；出现“等待安全恢复”时保留任务JSON、任务目录、数据库及素材`.imports/`，从运行日志定位冲突并核对文件哈希/引用。不要删除任务日志、手改提交标记或移除文件来强行解锁，无法证明归属时保持维护。

## 禁止事项

- 禁止 `git clean -fdx`、`rm -rf` 仓库或仓库内目录、重新 `git clone`（会删除仓库内数据；生产数据在 `/var/lib/artdatabase/` 不受影响，但旧库可能仍在仓库内）；
- 禁止用 `nohup`、PM2、Docker 再起一个服务，端口只能由 systemd 服务管理；
- 禁止零散执行 `npm install` / `npm run build` / `systemctl restart`，一切以 `deploy.sh` 为准。

## 排查

```bash
sudo systemctl status artdatabase --no-pager
sudo journalctl -u artdatabase -n 100 --no-pager
./scripts/check-production.sh
ls -l /var/lib/artdatabase/ /var/lib/artdatabase/backups/
```

## 交付前验证

```bash
cd app
npm ci
npm run typecheck
npm test
npm run build
bash scripts/test-deploy.sh   # 部署脚本测试（lib 单测 + 迁移决策 + 生产检查正反用例 + deploy 端到端）
```

不要提交 `node_modules/`、`app/dist/`、数据库、上传图片或日志。
