import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { AppError, filenameHeader } from './util.mjs';

const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let value = i;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  crcTable[i] = value >>> 0;
}
const updateCrc = (crc, chunk) => {
  for (const value of chunk) crc = crcTable[(crc ^ value) & 255] ^ (crc >>> 8);
  return crc >>> 0;
};

function zipDate(date = new Date()) {
  const year = Math.max(1980, Math.min(2107, date.getUTCFullYear()));
  return {
    date: ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
    time: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1),
  };
}

/** Streaming, uncompressed UTF-8 ZIP; no arbitrary filenames or shell execution. */
export async function streamZip(entries, response) {
  const central = [];
  let offset = 0;
  const stamp = zipDate();
  const write = async buffer => {
    if (response.destroyed) throw new Error('下载连接已关闭');
    if (!response.write(buffer)) await new Promise((resolve, reject) => {
      const cleanup = () => { response.off('drain', ready); response.off('close', closed); response.off('error', failed); };
      const ready = () => { cleanup(); resolve(); };
      const closed = () => { cleanup(); reject(new Error('下载连接已关闭')); };
      const failed = error => { cleanup(); reject(error); };
      response.once('drain', ready); response.once('close', closed); response.once('error', failed);
    });
    offset += buffer.length;
    if (offset > 0xffffff00) throw new Error('导出超过ZIP32限制，请使用服务器备份');
  };
  for (const entry of entries) {
    if (!entry.name || entry.name.startsWith('/') || entry.name.includes('\\') || entry.name.split('/').some(x => x === '..' || x === '.')) {
      throw new Error('无效的归档文件名');
    }
    const name = Buffer.from(entry.name, 'utf8');
    const start = offset;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0808, 6);
    local.writeUInt16LE(stamp.time, 10);
    local.writeUInt16LE(stamp.date, 12);
    local.writeUInt16LE(name.length, 26);
    await write(local);
    await write(name);
    let crc = 0xffffffff;
    let size = 0;
    const source = entry.file ? createReadStream(entry.file) : [Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data || '', 'utf8')];
    for await (const chunk of source) {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      crc = updateCrc(crc, data);
      size += data.length;
      await write(data);
    }
    crc = (crc ^ 0xffffffff) >>> 0;
    const descriptor = Buffer.alloc(16);
    descriptor.writeUInt32LE(0x08074b50, 0);
    descriptor.writeUInt32LE(crc, 4);
    descriptor.writeUInt32LE(size, 8);
    descriptor.writeUInt32LE(size, 12);
    await write(descriptor);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0808, 8);
    header.writeUInt16LE(stamp.time, 12);
    header.writeUInt16LE(stamp.date, 14);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(size, 20);
    header.writeUInt32LE(size, 24);
    header.writeUInt16LE(name.length, 28);
    header.writeUInt32LE(start, 42);
    central.push(header, name);
  }
  const centralStart = offset;
  for (const part of central) await write(part);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(offset - centralStart, 12);
  end.writeUInt32LE(centralStart, 16);
  await write(end);
  response.end();
}

export function noteMarkdown(note, metadata) {
  const course = metadata.courses.find(value => value.id === note.course)?.name || '未分类';
  const concepts = metadata.concepts.filter(value => note.conceptIds.includes(value.id));
  const sourceLinks = note.sourceIds.map(sourceId => {
    const source = metadata.sources.find(value => value.id === sourceId);
    if (!source) return '';
    const extension = source.exportPath?.split('/').at(-1);
    return '- [' + source.name.replace(/[\[\]\\]/g, '\\$&') + '](../sources/' + encodeURIComponent(extension) + ')';
  }).filter(Boolean);
  const frontmatter = [
    '---',
    'id: ' + JSON.stringify(note.id),
    'title: ' + JSON.stringify(note.title),
    'course: ' + JSON.stringify(course),
    'status: ' + JSON.stringify(note.status),
    'version: ' + note.version,
    'created_at: ' + JSON.stringify(note.createdAt),
    'updated_at: ' + JSON.stringify(note.updatedAt),
    'deleted_at: ' + JSON.stringify(note.deletedAt),
    'concepts: ' + JSON.stringify(concepts.map(value => value.name)),
    '---', '',
  ].join('\n');
  const conceptLinks = concepts.map(concept => '- [' + concept.name.replace(/[\[\]\\]/g, '\\$&') + '](../concepts/' + concept.id + '.md)');
  return frontmatter + note.content + '\n\n' + (conceptLinks.length ? '## 关联概念\n\n' + conceptLinks.join('\n') + '\n\n' : '') + (sourceLinks.length ? '## 原始资料\n\n' + sourceLinks.join('\n') + '\n\n' : '') +
    (note.questions.length ? '## 学习疑问\n\n' + note.questions.map(q => '- [' + (q.resolved ? 'x' : ' ') + '] ' + q.text.replace(/\n/g, ' ')).join('\n') + '\n' : '');
}

export async function streamKnowledgeExport(store, userId, options, response) {
  const metadata = store.export(userId, options);
  const clean = value => value.replace(/[\x00-\x1f/\\:*?"<>|]/g, '_').slice(0, 100) || 'untitled';
  for (const note of metadata.notes) note.exportPath = (note.deletedAt ? 'trash/' : 'notes/') + clean(note.title) + '--' + note.id + '.md';
  const files = [];
  let totalSize = Buffer.byteLength(JSON.stringify(metadata));
  for (const source of metadata.sources) {
    const row = store.sourceRow(userId, source.id);
    if (row.stored_name !== basename(row.stored_name)) throw new AppError(500, '来源文件登记无效', 'EXPORT_INVALID_SOURCE');
    const file = join(store.uploadDir, row.stored_name);
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) throw new AppError(409, '部分原始资料缺失，导出已停止，请先恢复备份', 'EXPORT_SOURCE_MISSING');
    const cleanName = source.name.replace(/[\x00-\x1f/\\:*?"<>|]/g, '_').slice(0, 180) || 'source';
    source.exportPath = 'sources/' + source.id + '-' + cleanName;
    files.push({ name: source.exportPath, file });
    totalSize += info.size;
  }
  const entries = [{ name: 'metadata.json', data: JSON.stringify(metadata, null, 2) }];
  entries.push({ name: 'README.md', data: '# 辣椒学习库导出\n\nnotes/ 包含当前笔记，trash/ 包含回收站中的笔记，sources/ 包含原始附件，concepts/ 与 paths/ 提供可点击的概念与路径页面。metadata.json 保留全部修订、概念、关系与学习路径；不包含登录密码、会话或模型凭据。\n\n这是可迁移的资料包。完整服务器恢复请使用部署目录的备份与恢复脚本，不能仅用这个ZIP替换运行中的数据库。\n' });
  for (const note of metadata.notes) {
    const data = noteMarkdown(note, metadata);
    totalSize += Buffer.byteLength(data);
    entries.push({ name: note.exportPath, data });
  }
  const label = value => value.replace(/[\[\]\\]/g, '\\$&');
  const labels = { prerequisite: '建议先学', related: '相关', example: '例题关联', explains: '解释' };
  for (const concept of metadata.concepts) {
    const relatedNotes = metadata.notes.filter(note => !note.deletedAt && note.conceptIds.includes(concept.id));
    const relations = metadata.relations.filter(edge => (edge.from === concept.id || edge.to === concept.id) && (!edge.sourceNoteId || metadata.notes.some(note => note.id === edge.sourceNoteId && !note.deletedAt)));
    let data = '# ' + concept.name + '\n\n' + concept.description + '\n\n## 相关笔记\n\n' + relatedNotes.map(note => '- [' + label(note.title) + '](../' + note.exportPath.split('/').map(encodeURIComponent).join('/') + ')').join('\n');
    data += '\n\n## 概念关联\n\n' + relations.map(edge => {
      const otherId = edge.from === concept.id ? edge.to : edge.from;
      const other = metadata.concepts.find(value => value.id === otherId);
      return '- ' + (edge.from === concept.id ? '指向' : '来自') + ' [' + label(other?.name || otherId) + '](' + otherId + '.md)：' + labels[edge.type] + '（' + (edge.status === 'confirmed' ? '已确认' : '建议') + '）' + (edge.evidence ? '；依据：' + edge.evidence.replace(/\n/g, ' ') : '');
    }).join('\n') + '\n';
    entries.push({ name: 'concepts/' + concept.id + '.md', data });
    totalSize += Buffer.byteLength(data);
  }
  for (const path of metadata.paths) {
    const data = '# ' + path.title + '\n\n完成状态由用户手动标记，不等同于系统评价已掌握。\n\n' + path.conceptIds.map((conceptId, index) => {
      const concept = metadata.concepts.find(value => value.id === conceptId);
      return (index + 1) + '. [' + label(concept?.name || conceptId) + '](../concepts/' + conceptId + '.md)' + (path.completedIds.includes(conceptId) ? '（已标记完成）' : '');
    }).join('\n') + '\n';
    entries.push({ name: 'paths/' + path.id + '.md', data });
    totalSize += Buffer.byteLength(data);
  }
  entries.push(...files);
  if (entries.length > 60000 || totalSize > 3 * 1024 ** 3) throw new AppError(413, '资料超过网页导出上限，请使用服务器备份脚本', 'EXPORT_TOO_LARGE');
  response.writeHead(200, {
    'Content-Type': 'application/zip',
    'Content-Disposition': filenameHeader('辣椒学习库-' + new Date().toISOString().slice(0, 10) + '.zip'),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  await streamZip(entries, response);
}
