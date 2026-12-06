// Installed inside Store's schema migration transaction; the service also uses
// these idempotent statements when constructed with an older test fixture.
export const RAG_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS rag_documents (
    note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id),
    note_version INTEGER NOT NULL,
    content_hash TEXT NOT NULL,
    chunk_revision TEXT NOT NULL,
    policy_version TEXT NOT NULL,
    title TEXT NOT NULL,
    chunk_count INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS rag_documents_owner ON rag_documents(user_id,note_version)`,
  `CREATE TABLE IF NOT EXISTS rag_chunks (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    note_id TEXT NOT NULL REFERENCES rag_documents(note_id) ON DELETE CASCADE,
    note_version INTEGER NOT NULL,
    ordinal INTEGER NOT NULL,
    source_field TEXT NOT NULL CHECK(source_field IN ('content','title')),
    start_offset INTEGER NOT NULL,
    end_offset INTEGER NOT NULL,
    content TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    embedding_input TEXT NOT NULL,
    input_hash TEXT NOT NULL,
    UNIQUE(note_id,ordinal)
  )`,
  `CREATE INDEX IF NOT EXISTS rag_chunks_owner_note ON rag_chunks(user_id,note_id,note_version)`,
  `CREATE TABLE IF NOT EXISTS rag_vector_indexes (
    id TEXT PRIMARY KEY,
    model TEXT NOT NULL,
    model_revision TEXT NOT NULL,
    policy_version TEXT NOT NULL,
    chunk_revision TEXT NOT NULL,
    dimensions INTEGER,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS rag_vectors (
    index_id TEXT NOT NULL REFERENCES rag_vector_indexes(id) ON DELETE CASCADE,
    chunk_id TEXT NOT NULL REFERENCES rag_chunks(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id),
    input_hash TEXT NOT NULL,
    dimensions INTEGER NOT NULL,
    embedding BLOB NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY(index_id,chunk_id)
  )`,
  `CREATE INDEX IF NOT EXISTS rag_vectors_owner ON rag_vectors(user_id,index_id)`,
  `CREATE TABLE IF NOT EXISTS rag_index_errors (
    user_id TEXT NOT NULL REFERENCES users(id),
    index_id TEXT NOT NULL REFERENCES rag_vector_indexes(id) ON DELETE CASCADE,
    scope TEXT NOT NULL,
    note_version INTEGER,
    code TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    retry_after INTEGER NOT NULL,
    PRIMARY KEY(user_id,index_id,scope)
  )`,
];
