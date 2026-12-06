import { KnowledgeServiceError } from './knowledge-client.mjs';

export class KnowledgeAccessError extends Error {
  constructor(message = '个人学习库仅向已验证主人的可信私聊开放。') {
    super(message);
    this.name = 'KnowledgeAccessError';
    this.code = 'KNOWLEDGE_ACCESS_DENIED';
  }
}

function identity(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/.test(value)) return value;
  return null;
}

function dataObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
    Reflect.ownKeys(value).every(key => typeof key === 'string' &&
      Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value'));
}

function freezeSchema(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freezeSchema);
    Object.freeze(value);
  }
  return value;
}

/** This function consumes adapter metadata, never the text of a conversation. */
export function assertPrivateOwnerContext(context, ownerId) {
  const owner = identity(ownerId);
  if (!owner || !dataObject(context) || !['transportVerified', 'channel', 'conversationType', 'actorId'].every(key => Object.hasOwn(context, key)) || context.transportVerified !== true || context.channel !== 'qq' ||
      context.conversationType !== 'private' || context.groupId != null || context.group_id != null ||
      identity(context.actorId) !== owner) {
    throw new KnowledgeAccessError();
  }
  return owner;
}

const text = (maxLength, extra = {}) => ({ type: 'string', minLength: 1, maxLength, ...extra });
const recordId = text(128, { pattern: '^[A-Za-z0-9_-]+$' });
const stringList = { type: 'array', items: recordId, maxItems: 100 };
const version = { type: 'integer', minimum: 1 };

function validate(input, properties, required) {
  if (!dataObject(input)) {
    throw new TypeError('工具参数必须是 JSON 对象。');
  }
  // Never echo unknown keys: an attacker can put a credential in the key itself.
  for (const key of Reflect.ownKeys(input)) if (!Object.hasOwn(properties, key)) throw new TypeError('不允许的工具参数。');
  for (const key of required) if (!Object.hasOwn(input, key)) throw new TypeError(`缺少参数：${key}`);
  for (const [key, value] of Object.entries(input)) {
    const rule = properties[key];
    if (rule.type === 'string' && (typeof value !== 'string' || value.includes('\0') || value.trim().length < (rule.minLength || 0) || value.length > rule.maxLength || (rule.pattern && !new RegExp(rule.pattern).test(value)))) {
      throw new TypeError(`参数 ${key} 不是符合长度或格式要求的文字。`);
    }
    if (rule.type === 'integer' && (!Number.isSafeInteger(value) || value < rule.minimum || (rule.maximum !== undefined && value > rule.maximum))) throw new TypeError(`参数 ${key} 不是有效整数。`);
    if (rule.type === 'array' && (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > rule.maxItems ||
        Reflect.ownKeys(value).some(item => typeof item !== 'string' || (item !== 'length' && !/^(?:0|[1-9]\d*)$/.test(item)) || !Object.hasOwn(Object.getOwnPropertyDescriptor(value, item), 'value')) ||
        [...value].some((item) => typeof item !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(item)))) {
      throw new TypeError(`参数 ${key} 不是有效标识列表。`);
    }
    if (rule.enum && !rule.enum.includes(value)) throw new TypeError(`参数 ${key} 不在允许值中。`);
  }
  // Detach tool arguments from mutable objects controlled by an integration host.
  return structuredClone(input);
}

/**
 * Portable tool definitions, not a claim that a DSH plugin is installed.
 * Call once per verified incoming message, with a fresh immutable context.
 * Neither context nor ownerId appears in the model-facing parameter schema.
 */
export function createPrivateKnowledgeTools({ client, ownerId, trustedContext } = {}) {
  const owner = assertPrivateOwnerContext(trustedContext, ownerId);
  if (!client || typeof client.listNotes !== 'function') throw new TypeError('需要 Knowledge Service 客户端。');
  const context = Object.freeze({
    channel: trustedContext.channel,
    conversationType: trustedContext.conversationType,
    actorId: identity(trustedContext.actorId),
    groupId: trustedContext.groupId,
    transportVerified: trustedContext.transportVerified,
  });

  function tool(name, description, properties, required, run) {
    const inputSchema = freezeSchema({ type: 'object', properties: structuredClone(properties), required: [...required], additionalProperties: false });
    return Object.freeze({
      name, description, inputSchema,
      execute: async (input = {}) => {
        assertPrivateOwnerContext(context, owner);
        return run(validate(input, inputSchema.properties, inputSchema.required));
      },
    });
  }

  return Object.freeze([
    tool('knowledge_search_notes', '在主人个人学习库内按关键词搜索笔记；不读取群库、服务器文件或凭据。', {
      query: text(300), course: recordId,
    }, [], ({ query, course }) => client.listNotes({ query, course })),
    tool('knowledge_retrieve', '在主人个人库内按学习问题检索片段，返回后端提供的真实来源、版本与检索模式；不需要聊天生成模型。', {
      question: text(2000), noteId: recordId, limit: { type: 'integer', minimum: 1, maximum: 12 },
    }, ['question'], (input) => client.retrieve(input)),
    tool('knowledge_get_note', '读取个人库中一篇指定笔记及其版本。', {
      noteId: recordId,
    }, ['noteId'], ({ noteId }) => client.getNote(noteId)),
    tool('knowledge_get_learning_map', '读取个人库现有课程、概念、关系和学习路径，先查重再建立关联。', {}, [], async () => {
      const { courses, concepts, relations, paths } = await client.getBootstrap();
      return { courses, concepts, relations, paths };
    }),
    tool('knowledge_record_draft', '按主人当前私聊的记录要求保存学习草稿。不会自动发布、分享或声称已掌握。', {
      title: text(200), content: text(100_000), course: recordId,
      conceptIds: stringList, sourceIds: stringList,
    }, ['title', 'content'], (input) => client.createNote({ ...input, status: 'draft', type: 'note' })),
    tool('knowledge_update_draft', '更新一篇仍为草稿的笔记，必须携带已读取版本；冲突时保留原稿并返回当前版本。', {
      noteId: recordId, version, title: text(200), content: text(100_000),
    }, ['noteId', 'version', 'title', 'content'], async ({ noteId, version: expected, title, content }) => {
      const current = await client.getNote(noteId);
      if (current.deletedAt) throw new KnowledgeServiceError('笔记已删除，不能通过整理恢复。', { code: 'NOTE_DELETED', status: 409 });
      if (current.version !== expected) throw new KnowledgeServiceError('笔记已被修改，请根据当前版本重新整理。', { code: 'VERSION_CONFLICT', status: 409, current });
      if (current.status !== 'draft') throw new KnowledgeServiceError('已确认笔记不能由草稿工具覆盖；请另存建议草稿。', { code: 'DRAFT_ONLY', status: 409, current });
      return client.updateNote(noteId, {
        version: expected, title, content, status: 'draft', type: current.type,
        course: current.course, conceptIds: current.conceptIds, sourceIds: current.sourceIds,
        questions: current.questions, favorite: current.favorite,
      });
    }),
    tool('knowledge_organize', '调用已配置模型整理学习内容，只返回建议；模型未配置时明确失败。', {
      text: text(100_000), noteId: recordId, version, course: recordId,
    }, ['text'], (input) => {
      if (input.noteId && !input.version) throw new TypeError('整理已有笔记必须携带 version。');
      return client.organize(input);
    }),
    tool('knowledge_ask', '依据主人个人库回答学习问题，返回后端提供的真实来源。', {
      question: text(2000), noteId: recordId,
    }, ['question'], (input) => client.ask(input)),
    tool('knowledge_create_concept', '在个人库建立学习概念；内容来自主人资料或明确的整理要求。', {
      name: text(120), description: text(4000), course: recordId,
    }, ['name'], (input) => client.createConcept(input)),
    tool('knowledge_suggest_relation', '提出两个既有概念之间的关系，始终标为 suggested 并保留依据；不自动确认。', {
      from: recordId, to: recordId,
      type: text(20, { enum: ['prerequisite', 'related', 'example', 'explains'] }),
      evidence: text(2000), sourceNoteId: recordId,
    }, ['from', 'to', 'type', 'evidence'], (input) => client.createRelation({ ...input, status: 'suggested' })),
    tool('knowledge_create_path', '按主人的整理要求把既有概念组织为学习路径建议；不标记已完成或已掌握。', {
      title: text(200), conceptIds: stringList,
    }, ['title', 'conceptIds'], (input) => {
      if (input.conceptIds.length === 0) throw new TypeError('学习路径至少包含一个既有概念。');
      return client.createPath(input);
    }),
  ]);
}
