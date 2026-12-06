import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { AppError, id, now, jsonParse, text, choice, boolean, stringArray, questions, version, summary } from './util.mjs';
import { RAG_SCHEMA } from './rag/schema.mjs';

const schema = [
  'CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY,name TEXT NOT NULL,password_hash TEXT,is_demo INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY,user_id TEXT REFERENCES users(id) ON DELETE CASCADE,csrf TEXT NOT NULL,expires_at INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at)',
  'CREATE TABLE IF NOT EXISTS courses (id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),name TEXT NOT NULL,color TEXT NOT NULL,is_example INTEGER NOT NULL DEFAULT 0,UNIQUE(user_id,name))',
  'CREATE TABLE IF NOT EXISTS concepts (id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),name TEXT NOT NULL,description TEXT NOT NULL,course TEXT NOT NULL DEFAULT \'\',aliases TEXT NOT NULL DEFAULT \'[]\',is_example INTEGER NOT NULL DEFAULT 0)',
  'CREATE INDEX IF NOT EXISTS concepts_owner ON concepts(user_id)',
  'CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),title TEXT NOT NULL,content TEXT NOT NULL,course TEXT NOT NULL DEFAULT \'\',status TEXT NOT NULL,type TEXT NOT NULL,concept_ids TEXT NOT NULL DEFAULT \'[]\',source_ids TEXT NOT NULL DEFAULT \'[]\',questions TEXT NOT NULL DEFAULT \'[]\',version INTEGER NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,summary TEXT NOT NULL,favorite INTEGER NOT NULL DEFAULT 0,deleted_at TEXT,last_visited_at TEXT,is_example INTEGER NOT NULL DEFAULT 0)',
  'CREATE INDEX IF NOT EXISTS notes_owner_active ON notes(user_id,deleted_at,updated_at)',
  'CREATE TABLE IF NOT EXISTS revisions (id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),note_id TEXT NOT NULL REFERENCES notes(id),version INTEGER NOT NULL,title TEXT NOT NULL,content TEXT NOT NULL,snapshot TEXT NOT NULL,created_at TEXT NOT NULL,UNIQUE(note_id,version))',
  'CREATE INDEX IF NOT EXISTS revisions_note ON revisions(user_id,note_id,version)',
  'CREATE TABLE IF NOT EXISTS relations (id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),from_id TEXT NOT NULL REFERENCES concepts(id),to_id TEXT NOT NULL REFERENCES concepts(id),type TEXT NOT NULL,status TEXT NOT NULL,evidence TEXT NOT NULL,source_note_id TEXT REFERENCES notes(id),created_at TEXT NOT NULL,is_example INTEGER NOT NULL DEFAULT 0,UNIQUE(user_id,from_id,to_id,type))',
  'CREATE TABLE IF NOT EXISTS paths (id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),title TEXT NOT NULL,concept_ids TEXT NOT NULL,completed_ids TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,is_example INTEGER NOT NULL DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS sources (id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),name TEXT NOT NULL,mime TEXT NOT NULL,size INTEGER NOT NULL,stored_name TEXT NOT NULL UNIQUE,created_at TEXT NOT NULL,text_preview TEXT NOT NULL,extraction_status TEXT NOT NULL,is_example INTEGER NOT NULL DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS activity (id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),action TEXT NOT NULL,title TEXT NOT NULL,note_id TEXT,created_at TEXT NOT NULL,is_example INTEGER NOT NULL DEFAULT 0)',
  'CREATE INDEX IF NOT EXISTS activity_owner ON activity(user_id,created_at)',
];

function mapNote(row) {
  if (!row) return null;
  return {
    id: row.id, title: row.title, content: row.content, course: row.course, status: row.status, type: row.type,
    conceptIds: jsonParse(row.concept_ids, []), sourceIds: jsonParse(row.source_ids, []), questions: jsonParse(row.questions, []),
    version: row.version, createdAt: row.created_at, updatedAt: row.updated_at, summary: row.summary,
    favorite: !!row.favorite, deletedAt: row.deleted_at, lastVisitedAt: row.last_visited_at, isExample: !!row.is_example,
  };
}

function mapConcept(row, noteCount = 0) {
  return { id: row.id, name: row.name, description: row.description, course: row.course, aliases: jsonParse(row.aliases, []), noteCount, isExample: !!row.is_example };
}

function mapRelation(row) {
  return { id: row.id, from: row.from_id, to: row.to_id, type: row.type, status: row.status, evidence: row.evidence, ...(row.source_note_id ? { sourceNoteId: row.source_note_id } : {}), createdAt: row.created_at, isExample: !!row.is_example };
}

function mapPath(row) {
  return { id: row.id, title: row.title, conceptIds: jsonParse(row.concept_ids, []), completedIds: jsonParse(row.completed_ids, []), createdAt: row.created_at, updatedAt: row.updated_at, isExample: !!row.is_example };
}

function mapSource(row) {
  if (!row) return null;
  return { id: row.id, name: row.name, mime: row.mime, size: row.size, createdAt: row.created_at, textPreview: row.text_preview, extractionStatus: row.extraction_status, isExample: !!row.is_example };
}

export class Store {
  constructor(dataDir) {
    this.dataDir = resolve(dataDir);
    this.uploadDir = join(this.dataDir, 'uploads');
    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    mkdirSync(this.uploadDir, { recursive: true, mode: 0o700 });
    this.databasePath = join(this.dataDir, 'library.sqlite');
    this.db = new DatabaseSync(this.databasePath);
    chmodSync(this.databasePath, 0o600);
    this.db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL;');
    const existingVersion = this.db.prepare('PRAGMA user_version').get().user_version;
    if (existingVersion > 2) { this.db.close(); throw new Error('数据库版本高于此程序支持的版本'); }
    this.transactionDepth = 0;
    try {
      this.transaction(() => {
        for (const sql of schema) this.db.exec(sql);
        for (const sql of RAG_SCHEMA) this.db.exec(sql);
        this.db.exec('PRAGMA user_version = 2');
      });
    } catch (error) { this.db.close(); throw error; }
  }

  close() { this.db.close(); }

  transaction(fn) {
    if (this.transactionDepth) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    this.transactionDepth++;
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
    finally { this.transactionDepth--; }
  }

  owner() { return this.db.prepare('SELECT * FROM users ORDER BY created_at LIMIT 1').get() || null; }
  user(userId) { return this.db.prepare('SELECT * FROM users WHERE id = ?').get(userId) || null; }

  activity(userId, action, title, noteId = null, isExample = false) {
    this.db.prepare('INSERT INTO activity (id,user_id,action,title,note_id,created_at,is_example) VALUES (?,?,?,?,?,?,?)').run(id(), userId, action, title.slice(0, 300), noteId, now(), Number(isExample));
    this.db.prepare('DELETE FROM activity WHERE user_id = ? AND id NOT IN (SELECT id FROM activity WHERE user_id = ? ORDER BY created_at DESC,id DESC LIMIT 500)').run(userId, userId);
  }

  listActivity(userId) {
    return this.db.prepare('SELECT * FROM activity WHERE user_id = ? ORDER BY created_at DESC,id DESC LIMIT 40').all(userId).map(row => ({ id: row.id, action: row.action, title: row.title, ...(row.note_id ? { noteId: row.note_id } : {}), createdAt: row.created_at, isExample: !!row.is_example }));
  }

  courseId(userId, value) {
    const course = text(value, '课程ID', { max: 100 });
    if (!course) return '';
    if (!this.db.prepare('SELECT id FROM courses WHERE id = ? AND user_id = ?').get(course, userId)) throw new AppError(400, '课程不存在或不属于当前学习库', 'INVALID_COURSE');
    return course;
  }

  createCourse(userId, body, example = false) {
    const name = text(body.name, '课程名称', { min: 1, max: 80 });
    const color = text(body.color, '课程颜色', { max: 20, fallback: '#3977d5' });
    if (!/^#[a-fA-F0-9]{6}$/.test(color)) throw new AppError(400, '课程颜色须为六位十六进制色值', 'INVALID_COLOR');
    const previous = this.db.prepare('SELECT * FROM courses WHERE user_id = ? AND name = ?').get(userId, name);
    if (previous) return { id: previous.id, name: previous.name, color: previous.color, noteCount: this.listNotes(userId).filter(note => note.course === previous.id).length, isExample: !!previous.is_example };
    const course = { id: id(), name, color, noteCount: 0, isExample: example };
    this.db.prepare('INSERT INTO courses (id,user_id,name,color,is_example) VALUES (?,?,?,?,?)').run(course.id, userId, name, color, Number(example));
    return course;
  }

  listCourses(userId, notes = this.listNotes(userId)) {
    return this.db.prepare('SELECT * FROM courses WHERE user_id = ? ORDER BY name').all(userId).map(row => ({ id: row.id, name: row.name, color: row.color, noteCount: notes.filter(note => note.course === row.id).length, isExample: !!row.is_example }));
  }

  validateReferences(userId, conceptIds, sourceIds) {
    for (const conceptId of conceptIds) if (!this.db.prepare('SELECT id FROM concepts WHERE id = ? AND user_id = ?').get(conceptId, userId)) throw new AppError(400, '关联概念不存在或不属于当前学习库', 'INVALID_CONCEPT');
    for (const sourceId of sourceIds) if (!this.db.prepare('SELECT id FROM sources WHERE id = ? AND user_id = ?').get(sourceId, userId)) throw new AppError(400, '来源不存在或不属于当前学习库', 'INVALID_SOURCE');
  }

  noteFields(userId, body, previous = {}) {
    const pick = (name, fallback) => body[name] === undefined ? (previous[name] ?? fallback) : body[name];
    const fields = {
      title: text(pick('title', ''), '笔记标题', { min: 1, max: 300 }),
      content: text(pick('content', ''), '笔记正文', { max: 200000, trim: false }),
      course: this.courseId(userId, pick('course', '')),
      status: choice(pick('status', 'draft'), '笔记状态', ['draft', 'ready', 'review'], 'draft'),
      type: choice(pick('type', 'note'), '笔记类型', ['note', 'exercise'], 'note'),
      conceptIds: stringArray(pick('conceptIds', []), '概念列表'), sourceIds: stringArray(pick('sourceIds', []), '来源列表'),
      questions: questions(pick('questions', [])), favorite: boolean(pick('favorite', false), '收藏'),
    };
    this.validateReferences(userId, fields.conceptIds, fields.sourceIds);
    return fields;
  }

  createNote(userId, body, example = false) {
    return this.transaction(() => {
      const fields = this.noteFields(userId, body);
      const noteId = id();
      const timestamp = now();
      this.db.prepare('INSERT INTO notes (id,user_id,title,content,course,status,type,concept_ids,source_ids,questions,version,created_at,updated_at,summary,favorite,deleted_at,last_visited_at,is_example) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(noteId, userId, fields.title, fields.content, fields.course, fields.status, fields.type, JSON.stringify(fields.conceptIds), JSON.stringify(fields.sourceIds), JSON.stringify(fields.questions), 1, timestamp, timestamp, summary(fields.content), Number(fields.favorite), null, null, Number(example));
      const note = this.getNote(userId, noteId);
      this.saveRevision(userId, note);
      this.activity(userId, 'created', note.title, note.id, example);
      return note;
    });
  }

  getNote(userId, noteId, { includeDeleted = false } = {}) {
    const row = this.db.prepare('SELECT * FROM notes WHERE id = ? AND user_id = ?' + (includeDeleted ? '' : ' AND deleted_at IS NULL')).get(noteId, userId);
    if (!row) throw new AppError(404, '笔记不存在或已移入回收站', 'NOTE_NOT_FOUND');
    return mapNote(row);
  }

  listNotes(userId, { q = '', course = '', status = '', deleted = false, all = false } = {}) {
    const clauses = ['user_id = ?'];
    const params = [userId];
    if (!all) clauses.push(deleted ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL');
    if (course) { clauses.push('course = ?'); params.push(text(course, '课程', { max: 100 })); }
    if (status) { clauses.push('status = ?'); params.push(choice(status, '状态', ['draft', 'ready', 'review'])); }
    if (q) {
      const search = '%' + text(q, '搜索', { max: 300 }).replace(/[\\%_]/g, '\\$&') + '%';
      clauses.push('(title LIKE ? ESCAPE \'\\\' OR content LIKE ? ESCAPE \'\\\' OR summary LIKE ? ESCAPE \'\\\')');
      params.push(search, search, search);
    }
    return this.db.prepare('SELECT * FROM notes WHERE ' + clauses.join(' AND ') + ' ORDER BY updated_at DESC,id DESC').all(...params).map(mapNote);
  }

  assertVersion(note, supplied) {
    version(supplied);
    if (note.version !== supplied) throw new AppError(409, '笔记已被其他操作修改，请对比最新版本后再保存', 'VERSION_CONFLICT', { current: note });
  }

  saveRevision(userId, note) {
    this.db.prepare('INSERT INTO revisions (id,user_id,note_id,version,title,content,snapshot,created_at) VALUES (?,?,?,?,?,?,?,?)').run(id(), userId, note.id, note.version, note.title, note.content, JSON.stringify(note), now());
  }

  updateNote(userId, noteId, body, action = 'updated') {
    return this.transaction(() => {
      const previous = this.getNote(userId, noteId, { includeDeleted: true });
      this.assertVersion(previous, body.version);
      if (previous.deletedAt) throw new AppError(409, '请先从回收站恢复笔记', 'NOTE_DELETED', { current: previous });
      const fields = this.noteFields(userId, body, previous);
      this.db.prepare('UPDATE notes SET title=?,content=?,course=?,status=?,type=?,concept_ids=?,source_ids=?,questions=?,favorite=?,summary=?,version=version+1,updated_at=? WHERE id=? AND user_id=? AND version=?').run(fields.title, fields.content, fields.course, fields.status, fields.type, JSON.stringify(fields.conceptIds), JSON.stringify(fields.sourceIds), JSON.stringify(fields.questions), Number(fields.favorite), summary(fields.content), now(), noteId, userId, previous.version);
      const note = this.getNote(userId, noteId);
      this.saveRevision(userId, note);
      this.activity(userId, action, note.title, note.id, note.isExample);
      return note;
    });
  }

  deleteNote(userId, noteId, suppliedVersion) {
    return this.transaction(() => {
      const previous = this.getNote(userId, noteId, { includeDeleted: true });
      this.assertVersion(previous, suppliedVersion);
      if (previous.deletedAt) return { ok: true };
      const timestamp = now();
      this.db.prepare('UPDATE notes SET deleted_at=?,updated_at=?,version=version+1 WHERE id=? AND user_id=?').run(timestamp, timestamp, noteId, userId);
      this.saveRevision(userId, this.getNote(userId, noteId, { includeDeleted: true }));
      this.activity(userId, 'deleted', previous.title, noteId, previous.isExample);
      return { ok: true };
    });
  }

  restoreNote(userId, noteId) {
    return this.transaction(() => {
      const previous = this.getNote(userId, noteId, { includeDeleted: true });
      if (!previous.deletedAt) return previous;
      this.db.prepare('UPDATE notes SET deleted_at=NULL,updated_at=?,version=version+1 WHERE id=? AND user_id=?').run(now(), noteId, userId);
      const note = this.getNote(userId, noteId);
      this.saveRevision(userId, note);
      this.activity(userId, 'restored', note.title, noteId, note.isExample);
      return note;
    });
  }

  revisions(userId, noteId) {
    this.getNote(userId, noteId, { includeDeleted: true });
    return this.db.prepare('SELECT * FROM revisions WHERE user_id=? AND note_id=? ORDER BY version DESC').all(userId, noteId).map(row => ({ ...jsonParse(row.snapshot, {}), id: row.id, noteId: row.note_id, version: row.version, title: row.title, content: row.content, createdAt: row.created_at }));
  }

  restoreRevision(userId, noteId, revisionId, suppliedVersion) {
    const row = this.db.prepare('SELECT * FROM revisions WHERE id=? AND note_id=? AND user_id=?').get(revisionId, noteId, userId);
    if (!row) throw new AppError(404, '历史版本不存在', 'REVISION_NOT_FOUND');
    const snapshot = jsonParse(row.snapshot);
    if (!snapshot) throw new AppError(500, '历史版本内容损坏', 'REVISION_INVALID');
    return this.updateNote(userId, noteId, { ...snapshot, version: suppliedVersion }, 'revision_restored');
  }

  visitNote(userId, noteId) {
    const note = this.getNote(userId, noteId);
    this.db.prepare('UPDATE notes SET last_visited_at=? WHERE id=? AND user_id=?').run(now(), noteId, userId);
    if (!note.lastVisitedAt || Date.now() - Date.parse(note.lastVisitedAt) > 300000) this.activity(userId, 'visited', note.title, noteId, note.isExample);
    return { ok: true };
  }

  createConcept(userId, body, example = false) {
    const concept = { id: id(), name: text(body.name, '概念名称', { min: 1, max: 120 }), description: text(body.description, '概念说明', { max: 10000 }), course: this.courseId(userId, body.course), aliases: stringArray(body.aliases, '别名', { max: 30 }), noteCount: 0, isExample: example };
    this.db.prepare('INSERT INTO concepts (id,user_id,name,description,course,aliases,is_example) VALUES (?,?,?,?,?,?,?)').run(concept.id, userId, concept.name, concept.description, concept.course, JSON.stringify(concept.aliases), Number(example));
    return concept;
  }

  listConcepts(userId, notes = this.listNotes(userId)) {
    return this.db.prepare('SELECT * FROM concepts WHERE user_id=? ORDER BY name').all(userId).map(row => mapConcept(row, notes.filter(note => note.conceptIds.includes(row.id)).length));
  }

  getConcept(userId, conceptId) {
    const row = this.db.prepare('SELECT * FROM concepts WHERE id=? AND user_id=?').get(conceptId, userId);
    if (!row) throw new AppError(404, '概念不存在', 'CONCEPT_NOT_FOUND');
    const notes = this.listNotes(userId).filter(note => note.conceptIds.includes(conceptId));
    const sourceIds = new Set(notes.flatMap(note => note.sourceIds));
    return {
      concept: mapConcept(row, notes.length), notes,
      relations: this.listRelations(userId).filter(relation => relation.from === conceptId || relation.to === conceptId),
      sources: this.listSources(userId).filter(source => sourceIds.has(source.id)),
      paths: this.listPaths(userId).filter(path => path.conceptIds.includes(conceptId)),
    };
  }

  updateConcept(userId, conceptId, body) {
    const previous = this.getConcept(userId, conceptId).concept;
    const fields = {
      name: text(body.name ?? previous.name, '概念名称', { min: 1, max: 120 }),
      description: text(body.description ?? previous.description, '概念说明', { max: 10000 }),
      course: this.courseId(userId, body.course ?? previous.course),
      aliases: stringArray(body.aliases ?? previous.aliases, '别名', { max: 30 }),
    };
    this.db.prepare('UPDATE concepts SET name=?,description=?,course=?,aliases=? WHERE id=? AND user_id=?').run(fields.name, fields.description, fields.course, JSON.stringify(fields.aliases), conceptId, userId);
    return { ...previous, ...fields };
  }

  listRelations(userId, { all = false } = {}) {
    return this.db.prepare('SELECT r.* FROM relations r WHERE r.user_id=?' + (all ? '' : ' AND (r.source_note_id IS NULL OR EXISTS (SELECT 1 FROM notes n WHERE n.id=r.source_note_id AND n.user_id=r.user_id AND n.deleted_at IS NULL))') + ' ORDER BY r.created_at DESC').all(userId).map(mapRelation);
  }

  createRelation(userId, body, example = false) {
    const from = text(body.from, '起点概念', { min: 1, max: 100 });
    const to = text(body.to, '终点概念', { min: 1, max: 100 });
    this.validateReferences(userId, [from, to], []);
    if (from === to) throw new AppError(400, '关联需要两个不同概念', 'INVALID_RELATION');
    const type = choice(body.type, '关系类型', ['prerequisite', 'related', 'example', 'explains'], 'related');
    const status = choice(body.status, '关系状态', ['confirmed', 'suggested'], 'suggested');
    const evidence = text(body.evidence, '关联依据', { max: 4000 });
    const sourceNoteId = body.sourceNoteId ? text(body.sourceNoteId, '依据笔记', { min: 1, max: 100 }) : null;
    if (sourceNoteId) this.getNote(userId, sourceNoteId);
    if (this.db.prepare('SELECT id FROM relations WHERE user_id=? AND from_id=? AND to_id=? AND type=?').get(userId, from, to, type)) throw new AppError(409, '此概念关联已经存在', 'RELATION_EXISTS');
    const relationId = id();
    this.db.prepare('INSERT INTO relations (id,user_id,from_id,to_id,type,status,evidence,source_note_id,created_at,is_example) VALUES (?,?,?,?,?,?,?,?,?,?)').run(relationId, userId, from, to, type, status, evidence, sourceNoteId, now(), Number(example));
    return mapRelation(this.db.prepare('SELECT * FROM relations WHERE id=? AND user_id=?').get(relationId, userId));
  }

  deleteRelation(userId, relationId) {
    if (!this.db.prepare('DELETE FROM relations WHERE id=? AND user_id=?').run(relationId, userId).changes) throw new AppError(404, '关联不存在', 'RELATION_NOT_FOUND');
    return { ok: true };
  }

  updateRelation(userId, relationId, body) {
    const row = this.db.prepare('SELECT * FROM relations WHERE id=? AND user_id=?').get(relationId, userId);
    if (!row) throw new AppError(404, '关联不存在', 'RELATION_NOT_FOUND');
    const status = choice(body.status ?? row.status, '关系状态', ['confirmed', 'suggested']);
    const evidence = text(body.evidence ?? row.evidence, '关联依据', { max: 4000 });
    const sourceNoteId = body.sourceNoteId === undefined ? row.source_note_id : (body.sourceNoteId ? text(body.sourceNoteId, '依据笔记', { min: 1, max: 100 }) : null);
    if (sourceNoteId) this.getNote(userId, sourceNoteId);
    this.db.prepare('UPDATE relations SET status=?,evidence=?,source_note_id=? WHERE id=? AND user_id=?').run(status, evidence, sourceNoteId, relationId, userId);
    return mapRelation(this.db.prepare('SELECT * FROM relations WHERE id=? AND user_id=?').get(relationId, userId));
  }

  listPaths(userId) { return this.db.prepare('SELECT * FROM paths WHERE user_id=? ORDER BY updated_at DESC').all(userId).map(mapPath); }

  createPath(userId, body, example = false) {
    const title = text(body.title, '路径标题', { min: 1, max: 200 });
    const conceptIds = stringArray(body.conceptIds, '路径概念', { max: 100 });
    if (!conceptIds.length) throw new AppError(400, '学习路径至少包含一个概念', 'EMPTY_PATH');
    this.validateReferences(userId, conceptIds, []);
    const path = { id: id(), title, conceptIds, completedIds: [], createdAt: now(), updatedAt: now(), isExample: example };
    this.db.prepare('INSERT INTO paths (id,user_id,title,concept_ids,completed_ids,created_at,updated_at,is_example) VALUES (?,?,?,?,?,?,?,?)').run(path.id, userId, title, JSON.stringify(conceptIds), '[]', path.createdAt, path.updatedAt, Number(example));
    return path;
  }

  updatePath(userId, pathId, body) {
    const row = this.db.prepare('SELECT * FROM paths WHERE id=? AND user_id=?').get(pathId, userId);
    if (!row) throw new AppError(404, '学习路径不存在', 'PATH_NOT_FOUND');
    const previous = mapPath(row);
    const title = text(body.title ?? previous.title, '路径标题', { min: 1, max: 200 });
    const conceptIds = stringArray(body.conceptIds ?? previous.conceptIds, '路径概念', { max: 100 });
    if (!conceptIds.length) throw new AppError(400, '学习路径至少包含一个概念', 'EMPTY_PATH');
    this.validateReferences(userId, conceptIds, []);
    const completedIds = body.completedIds === undefined ? previous.completedIds.filter(value => conceptIds.includes(value)) : stringArray(body.completedIds, '完成的概念', { max: 100 });
    if (completedIds.some(value => !conceptIds.includes(value))) throw new AppError(400, '只能标记路径内的概念', 'INVALID_COMPLETION');
    const updatedAt = now();
    this.db.prepare('UPDATE paths SET title=?,concept_ids=?,completed_ids=?,updated_at=? WHERE id=? AND user_id=?').run(title, JSON.stringify(conceptIds), JSON.stringify(completedIds), updatedAt, pathId, userId);
    return { ...previous, title, conceptIds, completedIds, updatedAt };
  }

  deletePath(userId, pathId) {
    if (!this.db.prepare('DELETE FROM paths WHERE id=? AND user_id=?').run(pathId, userId).changes) throw new AppError(404, '学习路径不存在', 'PATH_NOT_FOUND');
    return { ok: true };
  }

  createSource(userId, fields) {
    const sourceId = id();
    this.db.prepare('INSERT INTO sources (id,user_id,name,mime,size,stored_name,created_at,text_preview,extraction_status,is_example) VALUES (?,?,?,?,?,?,?,?,?,?)').run(sourceId, userId, fields.name, fields.mime, fields.size, fields.storedName, now(), fields.textPreview || '', fields.extractionStatus, Number(fields.isExample || false));
    return this.getSource(userId, sourceId);
  }

  sourceRow(userId, sourceId) {
    const row = this.db.prepare('SELECT * FROM sources WHERE id=? AND user_id=?').get(sourceId, userId);
    if (!row) throw new AppError(404, '来源不存在', 'SOURCE_NOT_FOUND');
    return row;
  }
  getSource(userId, sourceId) { return mapSource(this.sourceRow(userId, sourceId)); }
  listSources(userId) { return this.db.prepare('SELECT * FROM sources WHERE user_id=? ORDER BY created_at DESC').all(userId).map(mapSource); }

  bootstrap(userId, options) {
    const notes = this.listNotes(userId);
    const concepts = this.listConcepts(userId, notes);
    const user = this.user(userId);
    return { notes, courses: this.listCourses(userId, notes), concepts, relations: this.listRelations(userId), paths: this.listPaths(userId), activity: this.listActivity(userId), stats: { notes: notes.length, concepts: concepts.length, questions: notes.reduce((sum, note) => sum + note.questions.filter(q => !q.resolved).length, 0), sources: this.listSources(userId).length }, aiConfigured: options.aiConfigured, demo: options.demo, user: { id: user.id, name: user.name } };
  }

  export(userId, options) {
    const user = this.user(userId);
    const notes = this.listNotes(userId, { all: true });
    return { format: 'lajiao-library', version: 1, exportedAt: now(), demo: options.demo, user: { id: user.id, name: user.name }, notes, courses: this.listCourses(userId), concepts: this.listConcepts(userId), relations: this.listRelations(userId, { all: true }), paths: this.listPaths(userId), sources: this.listSources(userId), revisions: notes.flatMap(note => this.revisions(userId, note.id)), activity: this.listActivity(userId) };
  }
}
