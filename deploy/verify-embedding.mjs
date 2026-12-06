// Run inside the app container. Never print the bearer token or user documents.
import { EmbeddingClient } from '../server/rag/embeddings.mjs';

const baseUrl = process.env.LAJIAO_EMBEDDING_BASE_URL;
const apiKey = process.env.LAJIAO_EMBEDDING_API_KEY;
const model = process.env.LAJIAO_EMBEDDING_MODEL;
const dimensions = Number(process.env.LAJIAO_EMBEDDING_DIMENSIONS);
if (!baseUrl || !apiKey || !model || !Number.isInteger(dimensions) || dimensions < 1) {
  throw new Error('Embedding configuration is incomplete; deployment verification failed.');
}
const prefix = process.env.LAJIAO_EMBEDDING_QUERY_PREFIX || '';
// Reuse application URL validation/normalization: base /v1 and a complete
// /v1/embeddings URL are both supported, with the same HTTPS/private-host rules.
const client = new EmbeddingClient({
  embeddingBaseUrl: baseUrl,
  embeddingApiKey: apiKey,
  embeddingModel: model,
  embeddingDimensions: dimensions,
  embeddingTimeoutMs: 60000,
});
const input = [
  `${prefix}Python 中如何方便地拼接文件路径？`,
  'Python pathlib 提供面向对象的文件系统路径，可以使用 Path 和斜杠运算符拼接目录与文件名。',
  '折纸是一种把纸张折叠成动物或几何形状的手工活动。',
];
let vectors;
try {
  ({ vectors } = await client.embed(input));
} catch (error) {
  throw new Error(`Embedding verification failed (${error.code || 'UNAVAILABLE'}); check endpoint and model configuration.`);
} finally {
  client.close();
}
const similarity = (a, b) => a.reduce((sum, value, index) => sum + value * b[index], 0);
const related = similarity(vectors[0], vectors[1]);
const unrelated = similarity(vectors[0], vectors[2]);
if (!(related > unrelated)) throw new Error('Semantic smoke test failed: relevant text did not outrank the unrelated control.');
console.log(JSON.stringify({ ok: true, model, dimensions, realEndpoint: true, check: 'pathlib query ranks pathlib over origami', related: Number(related.toFixed(4)), unrelated: Number(unrelated.toFixed(4)), note: 'A deployment smoke check, not a retrieval benchmark.' }));
