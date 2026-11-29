import { Client as PgClient } from 'pg';
import mysql from 'mysql2/promise';
import { DatabaseConnection, KnowledgeDocument } from '../../models';
import { decrypt } from '../../utils/crypto';
import { logger } from '../../utils/logger';
import { indexRawText, deleteDocumentKnowledge } from '../ingestion/processor';

const FORBIDDEN_SQL =
  /\b(insert|update|delete|drop|alter|truncate|create|grant|revoke|copy|call|execute|merge)\b/i;

function assertReadOnlyQuery(sql: string): void {
  if (FORBIDDEN_SQL.test(sql)) {
    throw new Error('Only read-only SELECT queries are allowed');
  }
  if (!/^\s*select\b/i.test(sql)) {
    throw new Error('Query must start with SELECT');
  }
}

async function syncPostgres(conn: {
  id: string;
  host?: string | null;
  port?: number | null;
  database?: string | null;
  username?: string | null;
  passwordEnc?: string | null;
  connectionUri?: string | null;
  selectedTables: string[];
}) {
  const client = conn.connectionUri
    ? new PgClient({ connectionString: decrypt(conn.connectionUri) })
    : new PgClient({
        host: conn.host || 'localhost',
        port: conn.port || 5432,
        database: conn.database || undefined,
        user: conn.username || undefined,
        password: conn.passwordEnc ? decrypt(conn.passwordEnc) : undefined,
      });

  await client.connect();
  try {
    await client.query('SET default_transaction_read_only = on');
    const tables =
      conn.selectedTables.length > 0
        ? conn.selectedTables
        : (
            await client.query<{ table_name: string }>(
              `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`
            )
          ).rows.map((r) => r.table_name);

    for (const table of tables) {
      if (!/^[a-zA-Z0-9_]+$/.test(table)) {
        logger.warn('Skipping unsafe table name', { table });
        continue;
      }
      const sql = `SELECT * FROM "${table}" LIMIT 500`;
      assertReadOnlyQuery(sql);
      const result = await client.query(sql);
      const text = result.rows
        .map((row) =>
          Object.entries(row)
            .map(([k, v]) => `${k}: ${v}`)
            .join(' | ')
        )
        .join('\n');

      if (!text.trim()) continue;

      const fileName = `db-pg-${conn.id}-${table}.txt`;
      const existing = await KnowledgeDocument.findOne({
        sourceType: 'DATABASE',
        fileName,
        status: { $ne: 'DELETED' },
      });
      if (existing) await deleteDocumentKnowledge(String(existing._id));

      await indexRawText({
        text: `Database table: ${table}\n\n${text}`,
        fileName,
        sourceType: 'DATABASE',
        category: 'database',
        metadata: { connectionId: conn.id, table, type: 'postgresql' },
      });
    }
  } finally {
    await client.end();
  }
}

async function syncMysql(conn: {
  id: string;
  host?: string | null;
  port?: number | null;
  database?: string | null;
  username?: string | null;
  passwordEnc?: string | null;
  selectedTables: string[];
}) {
  const connection = await mysql.createConnection({
    host: conn.host || 'localhost',
    port: conn.port || 3306,
    database: conn.database || undefined,
    user: conn.username || undefined,
    password: conn.passwordEnc ? decrypt(conn.passwordEnc) : undefined,
  });

  try {
    await connection.query('SET SESSION TRANSACTION READ ONLY');
    let tables = conn.selectedTables;
    if (tables.length === 0) {
      const [rows] = await connection.query<mysql.RowDataPacket[]>('SHOW TABLES');
      const key = Object.keys(rows[0] || {})[0];
      tables = rows.map((r) => String(r[key]));
    }

    for (const table of tables) {
      if (!/^[a-zA-Z0-9_]+$/.test(table)) continue;
      const sql = `SELECT * FROM \`${table}\` LIMIT 500`;
      assertReadOnlyQuery(sql);
      const [rows] = await connection.query<mysql.RowDataPacket[]>(sql);
      const text = rows
        .map((row) =>
          Object.entries(row)
            .map(([k, v]) => `${k}: ${v}`)
            .join(' | ')
        )
        .join('\n');
      if (!text.trim()) continue;

      const fileName = `db-mysql-${conn.id}-${table}.txt`;
      const existing = await KnowledgeDocument.findOne({
        sourceType: 'DATABASE',
        fileName,
        status: { $ne: 'DELETED' },
      });
      if (existing) await deleteDocumentKnowledge(String(existing._id));

      await indexRawText({
        text: `Database table: ${table}\n\n${text}`,
        fileName,
        sourceType: 'DATABASE',
        category: 'database',
        metadata: { connectionId: conn.id, table, type: 'mysql' },
      });
    }
  } finally {
    await connection.end();
  }
}

export async function syncDatabaseConnection(dbConnId: string): Promise<void> {
  const { IngestionJob } = await import('../../models');
  const conn = await DatabaseConnection.findById(dbConnId);
  if (!conn) throw new Error('Database connection not found');
  if (!conn.isReadOnly) throw new Error('Only read-only connections are supported');

  const job = await IngestionJob.create({
    dbConnId: conn._id,
    type: 'DATABASE_SYNC',
    status: 'PROCESSING',
    startedAt: new Date(),
  });

  conn.lastSyncStatus = 'PROCESSING';
  await conn.save();

  try {
    const plain = {
      id: String(conn._id),
      host: conn.host,
      port: conn.port,
      database: conn.database,
      username: conn.username,
      passwordEnc: conn.passwordEnc,
      connectionUri: conn.connectionUri,
      selectedTables: conn.selectedTables || [],
    };

    if (conn.type === 'POSTGRESQL') await syncPostgres(plain);
    else if (conn.type === 'MYSQL') await syncMysql(plain);
    else throw new Error(`Unsupported database type: ${conn.type}`);

    conn.lastSyncedAt = new Date();
    conn.lastSyncStatus = 'COMPLETED';
    await conn.save();

    job.status = 'COMPLETED';
    job.progress = 100;
    job.completedAt = new Date();
    await job.save();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    conn.lastSyncStatus = 'FAILED';
    await conn.save();
    job.status = 'FAILED';
    job.errorMessage = message;
    job.completedAt = new Date();
    await job.save();
    throw error;
  }
}
