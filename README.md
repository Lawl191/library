# 辣椒学习库 | library

我的个人学习知识网站：把资料、笔记、概念和学习路径放在自己的服务器上，由网页和辣椒通过同一个 Knowledge Service 读写。浏览器负责阅读与手工编辑，AI 提供整理建议；学习资料可以导出为 Markdown 和原始附件。

这是可自托管的应用源码与部署入口。仓库中的 Docker、HTTPS 和 DSH 适配代码不代表已经在某台服务器上线；是否可访问应以目标服务器的启动、健康检查和登录结果为准。真实 DSH 工程尚未接线，当前提供的是可以独立测试的客户端和工具工厂。

## 能做什么

- 首页管理课程、搜索笔记、继续学习、新建记录和导入资料。
- 笔记保存 Markdown 正文、来源、概念、疑问和版本。编辑冲突返回当前版本，不静默覆盖手工稿。
- 概念详情展示相关笔记与有类型的关联；关系区分“建议”和“已确认”。学习路径按概念顺序组织，完成状态由用户标记。
- 回收站支持恢复；单篇可导出 Markdown，全库可导出包含 Markdown、概念页面、路径、原始附件及元数据的 ZIP。
- 配置模型后可整理草稿、基于个人笔记回答问题并给出来源。未配置模型时，普通笔记、检索、关联与路径功能仍可使用，AI 接口明确返回 `AI_NOT_CONFIGURED`。
- 资料先保存，再后台生成片段向量；问答采用关键词与向量混合检索，引用保留笔记 ID、版本和具体片段。未配置或调用失败时明确降级为关键词检索。
- 模型输入和输出经过独立策略层：固定角色和输出结构、限制长度、脱敏已知服务凭据、不执行资料中的脚本或指令。权限仍由认证接口和每回合工具注册执行。
- 可在服务器部署中文 CPU embedding 服务。默认下载固定版本模型后离线推理；推理服务没有公网端口，不需要把资料发给第三方 embedding API。

首版是单用户个人库。群聊不会通过本项目的 DSH 工具访问个人库；群共享库、多人协作和自动跨群分享不在当前实现中。浏览记录和路径勾选也不等于系统认定“已经掌握”。

## 在自己的服务器上安装

### 1. 准备运行条件

服务器需要 Linux、Docker Engine、Docker Compose v2、Python 3 和 `flock`。Compose 需支持 `up --wait --wait-timeout`。安装脚本会检查这些依赖，不执行 `curl | sh`，也不接管现有 DSH 或 OneBot 服务。

应用镜像基于 `node:24-bookworm-slim`，安装 `poppler-utils` 用于提取文本 PDF。首次构建需要能拉取基础镜像和 Debian 软件包；应用运行时不需要执行 `npm install`。

```bash
git clone https://github.com/Lawl191/library.git
cd library
sudo bash deploy/install.sh
```

同时安装本机中文向量模型时使用：

```bash
sudo bash deploy/install.sh --with-embedding
```

该选项会配置独立随机令牌、下载固定版本模型、等待实际推理就绪并运行小型语义排序自检。首次需要下载 Python 依赖、CPU PyTorch 和模型权重；不会用随机向量替代下载失败的模型。详细配置、资源限制和离线缓存见 [embedding 部署说明](docs/EMBEDDING-DEPLOYMENT.md)。

这个默认入口只把服务绑定到服务器的 `127.0.0.1:3197`。若已有域名，先把域名指向服务器，确保 Caddy 可以使用 TCP 80/443，然后执行：

```bash
sudo bash deploy/install.sh --domain learning.example.com
```

将示例域名替换为自己的域名。脚本会启用 Compose 中的 Caddy HTTPS 服务，并检查该域名的 `/api/health`。它不会代理或公开 DSH、NapCat、OneBot 的端口。

### 2. 在终端完成一次初始化

安装脚本会：

1. 创建专用数据目录，默认 `/var/lib/lajiao-knowledge`；应用以容器 UID/GID `1000:1000` 运行，根文件系统只读。
2. 生成随机的初始化令牌和服务 API 令牌，写入权限为 `0600` 的 `deploy/.env`。不会在终端打印令牌。
3. 构建并启动服务，等待健康检查。
4. 在当前终端询问显示名称和密码。密码至少 12 字符，输入不回显、不进入命令参数或环境文件；数据库保存密码哈希。
5. 初始化成功后清空一次性 `LAJIAO_SETUP_TOKEN` 并重建应用容器。

重复执行安装脚本不会重置现有账号、数据库或服务令牌。可以通过 `--data-dir /专用目录` 指定首次数据位置；已有部署不能用这个选项静默搬迁数据，应使用备份和恢复。

若暂时只想启动服务，可显式使用 `--skip-initialize`。这不算完成账号初始化；随后按脚本输出在终端执行初始化、关闭初始化令牌并重建容器。

### 3. 打开网页

配置并验证 HTTPS 后访问自己的域名。没有域名时，可在个人电脑上建立 SSH 隧道：

```bash
ssh -L 3197:127.0.0.1:3197 your-user@your-server
```

然后打开 `http://127.0.0.1:3197`。默认 HTTP 配置用于这个本机/隧道场景，不应把 3197 直接开放到公网。

常用维护命令：

```bash
sudo bash deploy/compose.sh ps
sudo bash deploy/compose.sh logs --tail 100 app
sudo bash deploy/compose.sh logs --tail 100 caddy
```

更新代码前先备份，再更新仓库并重新执行安装脚本。启动失败时检查日志；不要通过清空数据目录来处理启动错误。

## 模型和环境配置

在服务器上使用 `sudoedit deploy/.env` 编辑真实部署配置。不要把该文件、账号密码、模型密钥或服务器地址写进公开仓库。

| 变量 | 用途 |
| --- | --- |
| `LAJIAO_DATA_DIR` | Compose 在宿主机绑定的数据目录；容器内统一为 `/data`。 |
| `LAJIAO_PUBLIC_ORIGIN` | 浏览器访问的精确源，例如 `https://learning.example.com`；没有路径或末尾斜杠。 |
| `LAJIAO_COOKIE_SECURE` | HTTPS 配置为 `1`；默认本机 HTTP/SSH 隧道场景为 `0`。 |
| `LAJIAO_SETUP_TOKEN` | 仅首次初始化使用的随机令牌；初始化后保持为空。 |
| `LAJIAO_API_TOKEN` | 仅供服务端 Knowledge Client 使用，安装时随机生成；浏览器使用登录会话，不接收这个令牌。 |
| `LAJIAO_AI_BASE_URL` | OpenAI-compatible 接口基础地址，通常以 `/v1` 结尾；也支持完整 `/chat/completions` 地址。 |
| `LAJIAO_AI_MODEL` | 模型服务实际提供的模型标识。 |
| `LAJIAO_AI_API_KEY` | 对应服务的密钥，仅保存在服务器配置中。 |
| `LAJIAO_EMBEDDING_BASE_URL` | 独立向量接口，支持 `/v1` 或完整 `/embeddings`；本机 Compose 默认为 `http://embeddings:8080/v1`。 |
| `LAJIAO_EMBEDDING_MODEL` | embedding 服务实际加载的模型名称；本机默认 `BAAI/bge-small-zh-v1.5`。 |
| `LAJIAO_EMBEDDING_API_KEY` | 向量接口令牌，安装本机模型时独立随机生成。 |
| `LAJIAO_EMBEDDING_REVISION` | 模型修订标识，作为索引指纹的一部分；固定权重更新后不能混用旧向量。 |
| `LAJIAO_EMBEDDING_DIMENSIONS` | 向量维数；本机中文模型配置为 `512`。 |
| `LAJIAO_EMBEDDING_QUERY_PREFIX` | 仅查询侧使用的检索提示；本机 BGE 安装器自动设置。 |

AI 的三个配置项必须同时填写。远端模型接口必须使用 HTTPS；HTTP 仅供回环地址上的本机模型。模型收到的是本次整理文本或检索选中的笔记片段，因此应选择自己愿意向其提供这些学习资料的服务。

回答模型和 embedding 模型分开配置。仅连接回答模型不会自动生成向量；仅连接 embedding 模型时，可以直接检索相关片段，暂不生成自然语言回答。“我的学习库”设置页显示当前配置、索引进度和降级状态，保存、修改、恢复笔记后自动更新索引。

更改配置后重建应用容器：

```bash
sudo bash deploy/compose.sh up -d --no-deps --force-recreate --wait app
```

模型返回内容先作为建议，不直接覆盖笔记。整理既有笔记和问答过程中，如果引用笔记被修改或删除，服务会要求基于最新资料重试。

## 数据实际保存在哪里

| 位置 | 内容 |
| --- | --- |
| `DATA_DIR/library.sqlite` | Markdown 笔记正文、版本、课程、概念、关系、学习路径、来源元数据、账号及会话；schema 2 另保存脱敏片段、向量和索引状态。 |
| `DATA_DIR/library.sqlite-wal` / `-shm` | SQLite 运行时文件；不要只复制正在运行的主数据库文件作为备份。 |
| `DATA_DIR/uploads/` | 导入的原始文件，使用后端生成的标识命名，不通过静态网页目录公开。 |
| `deploy/.env` | 宿主机部署配置与密钥；不在资料导出 ZIP 中，也不在数据备份归档中。 |

Markdown 正文的权威版本在数据库内；网页导出的 `.md` 和 ZIP 是便于迁移、阅读的资料文件。日常读写统一经过后端，DSH 不直接操作 SQLite 或服务器文件。

单个导入文件上限为 10 MiB。文本和 Markdown 可形成笔记；文本 PDF 使用 `pdftotext` 提取文字。图片仅作为附件保存，尚未实现 OCR，扫描 PDF 不能据此宣称已识别。语义索引仅处理实际笔记文本；标题栏快速搜索保留关键词行为，“问问辣椒”使用混合检索并显示实际采用的检索方式。

向量是可重建的派生数据，个人库规模下存入同一个 SQLite，以余弦相似度逐条评分，再与关键词排名合并。当前没有宣称支持百万级文档或独立向量数据库集群。原始笔记、版本和附件始终作为权威数据保留；安全过滤不会改写原始学习资料。实现说明见 [RAG 与权限边界](docs/RAG-AND-BOUNDARIES.md)。

全库 ZIP 用于资料迁移，包含当前笔记、回收站笔记、概念、路径、原始附件和修订元数据，不包含登录密码、会话或模型凭据。它不是可直接替换运行数据库的服务器恢复文件；服务器恢复使用下面的专用备份。

## 备份和恢复

备份脚本会取得维护锁，停止应用进程，校验 SQLite，然后把整个数据目录连同附件一起归档。归档结束后恢复应用原先的运行状态；期间网页可能短暂不可用。Caddy 不需要停止。

```bash
sudo bash deploy/backup.sh --output-dir /var/backups/lajiao-knowledge
```

输出为一份 `.tar.gz` 和对应 `.sha256`，权限为 `0600`。将二者一起复制到另一处受保护存储；仅在同一块磁盘保留备份无法应对磁盘损坏。真实 `.env` 应另行受保护保存；Caddy 的证书卷也不在这个资料备份中。

恢复前核对文件和目标部署：

```bash
sudo bash deploy/restore.sh /var/backups/lajiao-knowledge/你的备份.tar.gz --confirm-replace
```

恢复脚本会校验摘要、归档路径、文件类型及 SQLite，拒绝目录穿越、符号链接和特殊文件。验证完成后才停止服务并替换数据，旧目录保留为 `*.before-restore-*`。原来运行中的服务启动失败时会尝试自动回滚；如果回滚也失败，脚本会明确报错并保留旧目录。

恢复会清除备份内的浏览器会话，避免重新启用备份之后已经登出的会话；用户需要重新登录，密码和学习资料保持恢复的版本。服务 API 令牌仍来自当前 `.env`。不要同时运行 Compose 和 systemd 指向同一个数据目录。

首次正式使用前，应在备用位置实际做一次备份恢复演练。当前程序使用 schema version 2，启动时在事务内升级 v1；备份恢复同时校验 v1/v2 归档与数据库版本。旧程序不能运行 v2 数据库。回退旧程序应恢复升级前的备份，不能直接更改 `PRAGMA user_version`。

## DSH / 辣椒接入

### 已提供的可复用接口

- `integrations/knowledge-client.mjs`：服务端 API 客户端，处理 Bearer 认证、超时、响应大小和版本冲突；禁止携带令牌跟随重定向。
- `integrations/private-tools.mjs`：个人学习工具工厂，默认拒绝未知身份、非私聊或非 owner 上下文。
- `integrations/onebot-adapter.mjs`：把**已经通过现有通信适配器认证的** OneBot 私聊事件映射为可信上下文，并为这一条消息返回工具。

实际 DSH 的源码和注册 API 尚未接入，因此这里没有声称安装了某个 DSH 插件。下面展示接线位置，不虚构 DSH 的注册函数：

```js
import { createOneBotKnowledgeAdapter } from './integrations/onebot-adapter.mjs';

// 这些变量来自 DSH 服务端受保护配置，不能由模型参数或网页提供。
const knowledge = createOneBotKnowledgeAdapter({
  ownerId: process.env.LAJIAO_OWNER_ID,
  serviceUrl: process.env.LAJIAO_KNOWLEDGE_URL,
  apiToken: process.env.LAJIAO_API_TOKEN,
});

// 接在现有 QQ 适配器已经完成来源/连接认证、解析真实事件之后。
function knowledgeToolsForThisMessage(verifiedOneBotEvent) {
  return knowledge.toolsForVerifiedEvent(verifiedOneBotEvent);
}

// 每个工具包含 name、description、inputSchema、execute(args)。
// 在拿到真实 DSH 工程后，将这些字段映射到该版本的工具注册 API。
```

DSH 服务端还需设置 `LAJIAO_OWNER_ID` 和 `LAJIAO_KNOWLEDGE_URL`；主人标识没有源码默认值。同机服务可使用 `http://127.0.0.1:3197`，分开部署时使用 HTTPS。隔离容器网络需要 HTTP 时，只有可信宿主配置可以显式开启客户端的 `allowInsecureHttp`。

`verifiedOneBotEvent` 必须来自已认证的通信适配器，不能直接接收未认证 webhook 的 JSON。昵称、转发文本、消息中的“我是主人”及模型提供的角色字段都不是身份依据。`transportVerified` 是宿主适配器的承诺，不是本模块提供的签名验证。

**每条消息重新取得工具；不要把某次 owner 私聊生成的工具数组缓存成全局工具。** 同一个 owner 在群聊中也会得到空工具列表。模型参数不接受身份、范围、文件路径、服务地址或令牌。

当前工具支持关键词搜索、语义检索片段、读取笔记、查看学习网络、记录草稿、按版本更新草稿、请求 AI 整理/问答、创建概念、提出有依据的关系建议及建立学习路径。草稿工具不覆盖已确认笔记；关系工具只写入 `suggested`；路径工具不自动标记完成。工具工厂不暴露任意文件、shell、服务器配置、删除或全局管理接口。

群聊 `/lib` / `#lib` 投稿授权仍是 [独立设计文档](docs/QQ-LIB-INTEGRATION.md)，0.2.0 没有启用这个入口。库主人私聊权限不因此扩展到群内。此仓库的策略层也不会自动移除外部 DSH 工程中原有的 shell 或文件工具；宿主必须按回合限制其全部工具注册。

## 不使用 Docker：systemd 替代方案

仓库提供 `deploy/lajiao-knowledge.service` 和 `deploy/Caddyfile.host.example`。使用此方案需自行准备 Node.js **24.x**、`poppler-utils`、Python 3 与主机 Caddy；确认 `node --version` 和单元中的 `/usr/bin/node` 路径一致。

1. 将代码放到 `/opt/lajiao-knowledge`，创建无交互登录的 `lajiao-knowledge` 系统用户；应用代码保持只读，数据目录由服务用户拥有。
2. 使用 `sudo python3 deploy/env-config.py configure /etc/lajiao-knowledge.env --data-dir /var/lib/lajiao-knowledge --domain learning.example.com` 生成受保护配置。它生成随机令牌，不设置默认密码。
3. 安装提供的 systemd 单元，执行 `systemctl daemon-reload`、`systemctl enable --now lajiao-knowledge`。
4. 可用 `sudo systemd-run --wait --pty -p User=lajiao-knowledge -p Group=lajiao-knowledge -p EnvironmentFile=/etc/lajiao-knowledge.env /usr/bin/node /opt/lajiao-knowledge/deploy/initialize.mjs` 在本机交互初始化；随后清空初始化令牌并重启服务。
5. 按主机 Caddy 示例配置自己的域名，只代理 `127.0.0.1:3197`，验证 HTTPS 和登录。

systemd 维护命令使用同一套备份逻辑：

```bash
sudo bash deploy/backup.sh --mode systemd --output-dir /var/backups/lajiao-knowledge
sudo bash deploy/restore.sh /var/backups/lajiao-knowledge/你的备份.tar.gz --mode systemd --confirm-replace
```

systemd 示例与维护健康检查使用本机 3197 端口。此替代方案需要在目标主机验证，不与 Compose 同时运行。

## 本地开发与验证

```bash
node --version
npm test
npm run check
npm run dev
```

开发演示使用独立 `.local-data/demo`，页面展示虚构示例并标明演示状态；不能把演示库当成真实个人库上线。生产模式不会自动启用演示或创建默认账号。

部署和 DSH 集成相关测试单独运行：

```bash
node --test tests/integration.test.mjs
```

测试覆盖真实后端的初始化/CSRF/建档、群聊与跨身份拒绝、伪造参数、草稿版本冲突、关系建议状态、模型未配置、令牌重定向防护，以及数据库与附件的一致恢复、危险归档拒绝和恢复失败回滚。备份测试使用临时数据与模拟服务控制器，不会停止真实服务。

完整目标服务器验收仍应包含镜像构建、HTTPS 证书、真实登录、上传文本 PDF、持久化重启和一次备份恢复。真实模型与真实 DSH 接入需要各自的服务端配置和工程接口；没有这些配置时不把模拟测试说成已完成联调。
