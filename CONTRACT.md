# 辣椒学习库：首版实现契约

目标是可自托管的真实持久化应用，不是 localStorage 演示。Node.js 24，原生 http、node:sqlite，静态前端；运行时不依赖网络安装。个人学习数据单用户，中文界面，三主页面：首页/笔记/概念，附带路径、回收站和导出。预览仅使用明确标注的虚构示例。

## 文件归属
- backend agent: server/**, server.mjs, scripts/dev.mjs, tests/backend.test.mjs
- frontend agent: public/index.html, public/app.js, public/styles.css（勿改 vendor）
- integration agent: integrations/**, tests/integration.test.mjs, deploy/**, Dockerfile, .dockerignore, README.md
- root: package.json, CONTRACT.md, public/vendor/**, scripts 其余文件、集成修复、文档/打包。

## 运行
`node server.mjs`，PORT 默认 3197，HOST 默认 127.0.0.1，DATA_DIR 指向持久化目录；生产不自动启用演示。`npm run dev` 将运行 scripts/dev.mjs，设置 LAJIAO_DEMO=1、DATA_DIR=.local-data/demo，仅开发预览自动登录演示身份，UI 全程标注演示资料。生产无初始用户时 POST /api/setup 必须校验环境变量 LAJIAO_SETUP_TOKEN，未设置则禁止远程初始化。ADMIN/API_TOKEN/模型密钥不得有源码默认值。LAJIAO_API_TOKEN 对应唯一个人库，只给可信私聊适配器使用。

JSON响应直接返回数据；错误为 {error: string, code?:string, current?:Note}。所有 JSON cookie 写请求发送 X-CSRF-Token；CSRF 来自 /api/auth/status。请求 JSON Content-Type，拒绝意外 Origin。Bearer 服务请求不允许扩大到其他 scope。

## API
- GET /api/health -> {ok:true}
- GET /api/auth/status -> {authenticated,needsSetup,demo,csrfToken,user:{id,name}|null,aiConfigured}
- POST /api/setup {setupToken,name,password}; POST /api/login {password}; POST /api/logout
- GET /api/bootstrap -> {notes:Note[],courses:Course[],concepts:Concept[],relations:Relation[],paths:Path[],activity:Activity[],stats:{notes,concepts,questions,sources},aiConfigured,demo,user:{id,name}}
- GET /api/notes?q=&course=&status=&deleted=1 -> Note[]
- POST /api/notes {title,content,course,status?,type?,conceptIds?,sourceIds?,questions?} -> Note
- GET /api/notes/:id -> Note
- PUT /api/notes/:id {version,title,content,course,status,type,conceptIds,sourceIds,questions,favorite} -> Note; 409 返回 current，不能静默覆盖
- DELETE /api/notes/:id {version} -> {ok:true}，软删
- POST /api/notes/:id/restore -> Note（恢复已软删笔记）
- GET /api/notes/:id/revisions -> [{id,version,title,content,createdAt,...}]
- POST /api/notes/:id/revisions/:revisionId/restore {version} -> Note
- GET /api/notes/:id/export -> Markdown下载
- POST /api/notes/:id/visit -> {ok:true}，仅记录访问不标为已掌握
- POST /api/courses {name,color?} -> Course
- POST /api/concepts {name,description,course,aliases?} -> Concept
- GET /api/concepts/:id -> {concept,notes:Note[],relations:Relation[],sources:Source[],paths:Path[]}
- PUT /api/concepts/:id {name,description,course,aliases?} -> Concept
- POST /api/relations {from,to,type,status,evidence,sourceNoteId?} -> Relation，只有有效的同范围目标可连边
- PUT /api/relations/:id {status?,evidence?,sourceNoteId?} -> Relation，用于明确确认建议关系
- DELETE /api/relations/:id -> {ok:true}
- POST /api/paths {title,conceptIds} -> Path
- PUT /api/paths/:id {title?,conceptIds?,completedIds?} -> Path
- DELETE /api/paths/:id -> {ok:true}
- POST /api/import {name,mime,contentBase64,course?} -> {source:Source,note:Note|null,warnings:string[]}；单个文件<=10MiB，文本/Markdown入笔记，文本PDF用pdftotext，图片仅附件保存，无OCR不假称已识别
- GET /api/sources/:id -> Source；GET /api/sources/:id/download -> 附件下载，认证且nosniff；不能任意文件路径
- GET /api/export -> 全库JSON（含版本/关系/路径/来源元数据，备份另用专用脚本连同附件）
- GET /api/export?format=zip -> 可读Markdown笔记、概念与路径、原始附件及完整metadata.json归档；包含回收站与历史，不含登录会话或凭据
- POST /api/ai/organize {text,noteId?,version?,course?} -> {draft: {title,content,concepts:string[],questions:[]},savedNote:Note|null}。仅已配置模型时调用OpenAI-compatible endpoint；未配置返回503 code=AI_NOT_CONFIGURED，不能假装LLM。首版只返回建议草稿，前端允许另存或按原版本保存。
- POST /api/ai/ask {question,noteId?} -> {answer,sources:[{id,title}]}；仅检索授权个人库，返回真实引用，未配置返回503。

## Shapes
Note {id,title,content,course,status:'draft'|'ready'|'review',type:'note'|'exercise',conceptIds:string[],sourceIds:string[],questions:[{id,text,resolved:boolean}],version:number,createdAt,updatedAt,summary,favorite:boolean,deletedAt:null|string,lastVisitedAt:null|string,isExample?:boolean}
Course {id,name,color,noteCount?}
Concept {id,name,description,course,aliases:string[],noteCount?:number,isExample?:boolean}
Relation {id,from,to,type:'prerequisite'|'related'|'example'|'explains',status:'confirmed'|'suggested',evidence,sourceNoteId?:string,createdAt}
Path {id,title,conceptIds:string[],completedIds:string[],createdAt,updatedAt}
Source {id,name,mime,size,createdAt,textPreview?,extractionStatus:'text'|'attachment'|'failed'}
Activity {id,action,title,noteId?,createdAt}

## UI方向
简洁中文学习工作台。浅冷白背景、深海军蓝文字、清透蓝主色，少量青绿色点缀。左侧课程与主导航，中间宽内容区，右侧学习线索。正文16px以上。避免每屏同样三卡片、渐变背景、大标题营销页。自然排版、适度密度；手机变成抽屉导航和可切换详情。首屏有真实持久数据驱动列表、搜索、新建、导入、继续学习。所有按钮工作，错误与加载状态可见。示例只出现在开发演示库，不能冒充用户事实或生产数据。

## 约束
所有修改走后端，参数化SQL，文本输入限额，版本冲突，非root、无shell通用工具、路径由UUID决定、文件仅白名单类型、Markdown原始HTML不执行，任意外链协议需校验。草稿/关联建议与确认分开。删除后搜索/概念/问答均排除。手工编辑不得被AI旧版本覆盖。服务端会话HttpOnly，强密码哈希，速率限制，HTTPS生产Secure cookie。保留实际测试记录。
