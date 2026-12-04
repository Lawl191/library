import { writeFile, unlink } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { AppError, id, text } from './util.mjs';

const execute = promisify(execFile);
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
const allowed = {
  '.txt': ['text/plain', 'txt'], '.md': ['text/markdown', 'md'], '.markdown': ['text/markdown', 'md'],
  '.pdf': ['application/pdf', 'pdf'], '.png': ['image/png', 'png'], '.jpg': ['image/jpeg', 'jpg'],
  '.jpeg': ['image/jpeg', 'jpg'], '.webp': ['image/webp', 'webp'], '.gif': ['image/gif', 'gif'],
};

function validateMagic(bytes, mime) {
  if (mime === 'application/pdf' && bytes.subarray(0, 5).toString() !== '%PDF-') throw new AppError(400, '文件内容不是有效的PDF', 'FILE_TYPE_MISMATCH');
  if (mime === 'image/png' && !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new AppError(400, 'PNG文件头不匹配', 'FILE_TYPE_MISMATCH');
  if (mime === 'image/jpeg' && !(bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)) throw new AppError(400, 'JPEG文件头不匹配', 'FILE_TYPE_MISMATCH');
  if (mime === 'image/webp' && !(bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP')) throw new AppError(400, 'WebP文件头不匹配', 'FILE_TYPE_MISMATCH');
  if (mime === 'image/gif' && !['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString())) throw new AppError(400, 'GIF文件头不匹配', 'FILE_TYPE_MISMATCH');
}

export async function importSource(store, userId, body) {
  const name = text(body.name, '文件名', { min: 1, max: 255 });
  if (/[\/\\\u0000-\u001f\u007f]/.test(name) || name === '.' || name === '..') throw new AppError(400, '文件名无效', 'INVALID_FILENAME');
  const kind = allowed[extname(name).toLowerCase()];
  if (!kind) throw new AppError(415, '仅支持TXT、Markdown、PDF和PNG/JPEG/WebP/GIF图片', 'FILE_TYPE_UNSUPPORTED');
  const [mime, extension] = kind;
  const suppliedMime = text(body.mime, '文件类型', { max: 100 }).toLowerCase().split(';')[0];
  if (suppliedMime && suppliedMime !== 'application/octet-stream' && suppliedMime !== mime && !(mime === 'text/markdown' && suppliedMime === 'text/plain')) throw new AppError(400, '文件扩展名与类型不一致', 'FILE_TYPE_MISMATCH');
  if (typeof body.contentBase64 === 'string' && body.contentBase64.length > Math.ceil(MAX_FILE_BYTES / 3) * 4) throw new AppError(413, '文件不能超过10MiB', 'FILE_TOO_LARGE');
  const base64 = text(body.contentBase64, '文件内容', { min: 1, max: Math.ceil(MAX_FILE_BYTES / 3) * 4, trim: false });
  if (base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) throw new AppError(400, '文件编码无效', 'INVALID_BASE64');
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.toString('base64') !== base64) throw new AppError(400, '文件编码无效', 'INVALID_BASE64');
  if (!bytes.length || bytes.length > MAX_FILE_BYTES) throw new AppError(413, '文件必须非空且不超过10MiB', 'FILE_TOO_LARGE');
  validateMagic(bytes, mime);
  const course = store.courseId(userId, body.course);
  let extracted = '';
  if (mime.startsWith('text/')) {
    try { extracted = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { throw new AppError(400, '文本文件请使用UTF-8编码', 'INVALID_TEXT_ENCODING'); }
    if (extracted.includes('\0')) throw new AppError(400, '文本文件含有二进制内容', 'INVALID_TEXT');
  }
  const storedName = id() + '.' + extension;
  const destination = join(store.uploadDir, storedName);
  await writeFile(destination, bytes, { flag: 'wx', mode: 0o600 });
  const warnings = [];
  let extractionStatus = mime.startsWith('text/') ? 'text' : 'attachment';
  try {
    if (mime === 'application/pdf') {
      try {
        const output = await execute('pdftotext', ['-layout', '-enc', 'UTF-8', destination, '-'], { timeout: 15000, maxBuffer: 5 * 1024 * 1024, windowsHide: true, env: { PATH: process.env.PATH || '/usr/bin:/bin', LANG: 'C.UTF-8' } });
        extracted = output.stdout.replace(/\0/g, '').trim();
        extractionStatus = extracted ? 'text' : 'attachment';
        if (!extracted) warnings.push('PDF未提取到文字，已保存原附件；本应用未进行OCR。');
      } catch {
        extractionStatus = 'failed';
        warnings.push('PDF文字提取失败或超时，已保留原附件，未生成识别内容。');
      }
    } else if (mime.startsWith('image/')) warnings.push('图片仅作为原始附件保存，未进行OCR或图像内容识别。');
    if (extracted.length > 200000) warnings.push('提取文字超过笔记长度限制，笔记保留前200000字符，原文件完整保存。');
    const result = store.transaction(() => {
      const source = store.createSource(userId, { name, mime, size: bytes.length, storedName, textPreview: extracted.slice(0, 2000), extractionStatus });
      const note = extracted.trim() ? store.createNote(userId, { title: name.replace(/\.[^.]+$/, '').slice(0, 300) || name, content: extracted.slice(0, 200000), course, status: 'draft', sourceIds: [source.id] }) : null;
      if (!note) store.activity(userId, 'imported', name);
      return { source, note, warnings };
    });
    return result;
  } catch (error) {
    await unlink(destination).catch(() => {});
    throw error;
  }
}
