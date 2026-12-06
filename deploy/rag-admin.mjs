// Administrator-only local maintenance entry point; the service token stays in memory.
const action = process.argv[2] || 'status';
if (!['status', 'reindex'].includes(action) || process.argv.length > 3) throw new Error('Usage: node deploy/rag-admin.mjs [status|reindex]');
const token = process.env.LAJIAO_API_TOKEN;
if (!token) throw new Error('The service token is not configured in this process.');
const response = await fetch(`http://127.0.0.1:${process.env.PORT || '3197'}/api/rag/${action}`, {
  method: action === 'reindex' ? 'POST' : 'GET',
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  ...(action === 'reindex' ? { body: '{}' } : {}),
  signal: AbortSignal.timeout(30000),
  redirect: 'error',
});
if (!response.ok) throw new Error(`RAG maintenance returned HTTP ${response.status}; check service/account state.`);
console.log(JSON.stringify(await response.json(), null, 2));
