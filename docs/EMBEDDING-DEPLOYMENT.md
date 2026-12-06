# 中文 embedding 与 RAG 部署、验收和恢复

适用于本仓库的学习库服务。更新日期：2026-12-06。

## 1. 实现范围与当前验收状态

应用把笔记切成带来源、版本及位置的片段，保存在同一个 SQLite 数据库中。配置 embedding 后，用真实模型计算向量，与本地关键词检索合并；没有配置、模型尚未加载、服务超时或返回不合法向量时，保留关键词检索并返回明确的降级状态。生成式回答仍需要单独配置 `LAJIAO_AI_*`；embedding 只负责把文本转换成检索向量。

本次提供了完整的本地模型部署配方、协议测试、资源限制、schema 1/2 备份兼容和验收命令。当前开发执行环境没有 Docker、PyTorch、Transformers 和模型权重，目标服务器的 SSH 网络也不可达，因此 **尚未在真实模型、Docker 容器或目标服务器上完成运行验收**。Python 测试明确注入了协议用假引擎；它们不能作为模型效果证据。生产代码没有假向量、随机向量或演示模型开关。

## 2. 默认模型和实际推理

| 项目 | 默认值 / 行为 |
| --- | --- |
| 模型 | `BAAI/bge-small-zh-v1.5` |
| 固定模型提交 | `7999e1d3359715c523056ef9478215996d62a620` |
| 输出维度 | 512；实际模型维度、配置维度和返回向量均核验 |
| 模型权重格式 | 仅加载 `safetensors`，禁用远端自定义代码 |
| 推理 | CPU，Transformers `AutoTokenizer` / `AutoModel`，CLS pooling，L2 归一化 |
| 查询前缀 | `为这个句子生成表示以用于检索相关文章：`，由应用加在查询前；文档不加 |
| 依赖 | Python 3.12、CPU PyTorch 2.10.0、Transformers 4.57.6、Safetensors 0.7.0 |
| 模型缓存 | Docker 命名卷 `embedding_models`，不与文档数据库共享卷 |

模型维度、CLS pooling、归一化和查询指令来自 [BAAI 官方模型卡](https://huggingface.co/BAAI/bge-small-zh-v1.5)。固定提交和权重元数据可在 [官方模型 API](https://huggingface.co/api/models/BAAI/bge-small-zh-v1.5) 查询；其 safetensors 元数据约为 2,395 万参数。CPU 包来源参见 [PyTorch 官方历史版本安装说明](https://pytorch.org/get-started/previous-versions/)，直接依赖版本参见 [Transformers 4.57.6](https://pypi.org/project/transformers/4.57.6/) 和 [Safetensors 0.7.0](https://pypi.org/project/safetensors/0.7.0/)。直接依赖固定了版本；这不是包含所有传递依赖和镜像摘要的完整供应链锁定文件。

这是个人学习库的轻量 CPU 起点。建议为 embedding 额外预留至少 2 GiB 可用内存和数 GiB 磁盘，但这些是部署预算，**并非本服务器的实测占用或性能承诺**。配方限制推理容器最多 1.5 GiB / 2 CPU；目标主机资源不足时应调低负载，或选用已有的可信 embedding 服务。

## 3. 网络、权限和请求限制

`embedding-download` 是一次性任务：只从官方 Hugging Face Hub 下载指定模型提交的配置、分词器和 safetensors 文件，写入模型卷。它不挂载笔记、数据库、宿主机目录或 Docker socket，也不接收 embedding API key。它使用独立的 `embedding-download` profile，由安装脚本显式 `run --rm --no-deps` 执行；成功退出后才启动长驻服务，不进入 `up --wait` 的等待集合，也不会因普通 `up` 再次执行。

`embeddings` 推理容器只接入 `internal: true` 的 Docker 网络，不发布宿主机端口，且 `HF_HUB_OFFLINE=1`。只有应用容器与它共享该内部网络。模型加载失败或缓存缺失时，`/readyz` 返回 503，不会尝试把笔记发往其他服务。推理容器以 UID/GID 1000 运行，根文件系统和模型卷只读，去掉 Linux capabilities，禁止获得新权限；可写区域仅有大小受限的临时目录。

`POST /v1/embeddings` 必须带独立随机 Bearer token；无 token、短 token 或空默认值都不能启动可用模型服务。`deploy/install.sh --with-embedding` 生成本地专用 token，并把服务端与应用端配置成一致值。它与学习库服务 token、第三方模型 key 不同。

| 边界 | 默认限制 |
| --- | --- |
| HTTP 请求体 | 64 KiB；只接受 JSON 和明确的单个 Content-Length |
| 每请求输入数 | 16 条；应用侧更保守，为最多 8 条 |
| 单文本字符数 | 4,096 字符；应用侧输入最多 480 个 UTF-16 字符 |
| 单文本 token | 512，包含分词器特殊 token；超限拒绝，不静默截断文档 |
| 每批 token | 4,096 |
| 推理并发 | 1；忙时返回 429，不无限排队 |
| 请求速率 | 每分钟 60 个已认证、通过基本参数校验的请求 |
| HTTP 连接并发 | 8，另有有限的套接字接收队列 |
| 请求体读取超时 | 5 秒 |

`GET /healthz` 只代表 HTTP 进程活着；`GET /readyz` 必须在模型加载、维度检查和一次真实前向计算成功后才返回 200。它们不返回笔记、密钥或原始异常。模型服务日志只记录固定状态和异常类型，不记录输入文本或鉴权头。

服务保留标准的 OpenAI embedding 请求/响应形状，只支持浮点数组输出；模型名必须与启动配置一致。`dimensions` 如有提供，必须等于模型实际维度，不对模型向量任意截断。

## 4. 首次部署或升级

在目标服务器的仓库目录操作。先确保已安装 Docker Engine、Compose v2、Python 3、`flock`，且官方镜像源、PyTorch CPU 包源、PyPI 和 Hugging Face Hub 可以按服务器的网络政策访问。下载不可达时安装应明确失败，不以其他来源或假向量代替。

已有正式资料时，升级前先做一致性备份：

```bash
sudo bash deploy/backup.sh
```

首次安装或启用本地 embedding：

```bash
sudo bash deploy/install.sh --with-embedding
```

已准备域名和 HTTPS 时，可以沿用原安装方式：

```bash
sudo bash deploy/install.sh --with-embedding --domain study.example.com
```

默认网站只绑定服务器回环地址 `127.0.0.1:3197`。域名模式由 Caddy 提供 HTTPS。模型容器的 8080 端口始终不应映射到公网。

首次构建会下载 Python 依赖；一次性下载任务随后填充模型缓存。安装脚本等待服务健康状态，再从应用容器调用真实 embedding 端点，对“Python 路径拼接”查询、相关的 pathlib 文本和无关的折纸文本计算向量，检查维度、有效数值和相关排序。成功后才继续账号初始化。这是部署冒烟检查，不是完整检索评测。

`--skip-initialize` 只跳过交互式账号初始化，不跳过 embedding 的真实就绪检查。正常重新执行会保留账号、数据和令牌；已有 `local` 模式也会自动继续启用 embedding profile。`--with-embedding` 显式把模式切换为本地，并使用本地专用 token。

首次成功缓存后，可将受保护的 `deploy/.env` 中 `LAJIAO_EMBEDDING_OFFLINE` 设为 `1`，让下次一次性下载任务也只查本地缓存。推理容器本身始终离线。**不能在模型尚未下载时启用该值。**

## 5. 检查就绪、建立索引与查看实际检索模式

```bash
sudo bash deploy/compose.sh ps
sudo bash deploy/compose.sh logs --tail 80 embeddings
sudo bash deploy/compose.sh exec -T app node deploy/verify-embedding.mjs
```

下载任务输出在安装终端，`--rm` 完成后不保留一次性容器。若下载失败，先修复官方源访问或缓存空间，再重新执行安装脚本；脚本在失败时不会继续执行新版服务启动。若模型加载失败，检查日志中的固定状态、模型 ID / revision / 维度是否匹配、缓存是否完整，再重建或重启容器。不要只看 `/api/health` 就认定向量检索已成功。

账号初始化完成后，应用会在启动和笔记变更后安排增量索引。管理员也可明确触发一次扫描：

```bash
sudo bash deploy/compose.sh exec -T app node deploy/rag-admin.mjs reindex
sudo bash deploy/compose.sh exec -T app node deploy/rag-admin.mjs status
```

`reindex` 返回 `queued` 只代表任务已经排队，不能作为索引完成的证据。查看 `activeNotes`、`indexedNotes`、`indexedChunks`、`pendingNotes`、`lastError` 和 worker 状态：当前模型、分块方式和安全策略下的可用片段建好索引后，再执行网站问答或 `POST /api/rag/search`，检查实际返回的检索模式及来源。空学习库应先加入少量非敏感资料。

建议验收用两篇内容明显不同的笔记：一篇记录 pathlib，一篇记录二叉树。用不完全照搬原文的说法提问，例如“如何安全地组合文件夹和文件名”，核对命中文档、片段和来源；再编辑或删除笔记，确认旧版本不再进入检索。将该结果与关闭 embedding 时的关键词检索结果并列，才是课堂报告中有效的实际实验。

## 6. 使用已有外部 embedding 服务

在管理员终端编辑受保护的 `deploy/.env`，设置以下字段；不要把 key 放入 QQ 消息、网页、截图、源码或命令行参数：

```dotenv
LAJIAO_EMBEDDING_MODE=external
LAJIAO_EMBEDDING_BASE_URL=https://embedding.example/v1
LAJIAO_EMBEDDING_MODEL=你的实际模型名
LAJIAO_EMBEDDING_API_KEY=服务端密钥
LAJIAO_EMBEDDING_DIMENSIONS=实际输出维度
LAJIAO_EMBEDDING_REVISION=服务提供者可识别的模型版本
LAJIAO_EMBEDDING_QUERY_PREFIX=
```

按该模型的官方文档设置查询前缀；不要把 BGE 前缀强加给其他模型。应用与 `verify-embedding.mjs` 共用同一个客户端，既接受 `https://服务/v1`，也接受完整的 `https://服务/v1/embeddings`；不会重复拼接 `/embeddings`。外部地址必须使用 HTTPS，不能带 URL 内嵌凭据、查询字符串或重定向。应用会向所配置服务发送用于检索的笔记片段，和本地离线模型的资料流向不同，应由部署者明确选择。

随后重新执行原安装脚本，**不加 `--with-embedding`**；脚本保留外部字段，并停止之前的本地模型 profile。外部服务由管理员按其真实维度执行验收；仓库不会注册第三方账号或申请新的付费 API。需要纯关键词模式时，将 mode 设为 `off`，同时清空 `LAJIAO_EMBEDDING_BASE_URL`，然后重新应用配置。

## 7. 更换模型、备份与恢复

本地更换模型时，要同时核对模型名、固定 40 位提交、真实维度、pooling 和查询前缀。当前服务支持 CLS / masked mean pooling，适用于官方 Transformers 可原生加载、无需自定义代码的模型；并非任意模型换个名字就能得到正确的向量。修改配置后重新运行带 embedding 的安装流程，重新完成真实推理验收。

RAG 索引属于可再生成的数据；原始笔记、修订记录、来源和上传文件才是恢复依据。模型版本、分块策略或安全策略改变时，应用建立对应的新索引，不应混用旧向量。文档版本改变或删除后，旧片段也不能继续被采用。不要手工修改 `rag_*` 表；通过受保护的索引任务修复。

备份仍为完整 SQLite 数据库和附件的一致性归档，包括 `rag_documents`、`rag_chunks`、`rag_vector_indexes`、`rag_vectors` 和 `rag_index_errors`。脚本支持 schema 1 / 2，要求归档清单版本与实际 SQLite `user_version` 一致；未来未知版本会拒绝恢复。schema 1 的历史备份恢复后，由新版应用按迁移逻辑升级到 schema 2。

```bash
sudo bash deploy/backup.sh
sudo bash deploy/restore.sh /受保护的备份目录/lajiao-knowledge-时间戳.tar.gz --confirm-replace
```

保留原有的 SHA-256 旁文件、归档路径检查、拒绝符号链接和特殊文件、停服一致性、旧目录保留、浏览器会话失效、启动失败自动回滚。恢复不主动删除原始资料或已有索引；应用会重新核对模型/策略/文档版本，必要时再生成向量。

模型缓存不包含个人笔记，不属于应用数据备份。换机器后可重新从官方源下载相同固定提交；离线迁移时另行保留模型卷，或提前准备对应版本。`deploy/.env` 的账号服务 token 和模型 key 也不在数据归档里，需要单独受保护地迁移或重新生成，不能提交到 Git。

如果要回滚应用代码，应使用升级前的备份和对应代码版本；不能把已经升级为 schema 2 的数据库直接交给仅支持 schema 1 的旧代码。

## 8. 可重复的本地验证命令

```bash
python3 -m unittest discover -s embeddings -p 'test_*.py'
node --test tests/embedding_deploy.test.mjs
```

这些测试验证协议、鉴权、请求限制、错误向量拒绝、并发和速率、加载失败状态、配置幂等性以及备份兼容性。假引擎只存在于测试中。模型下载、真实语义排序、容器权限网络和目标服务器性能，必须另按上面的真实部署命令验收并记录，不能用这些单元测试替代。
