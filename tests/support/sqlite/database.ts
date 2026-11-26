import { createRequire } from "node:module";

export interface TestSqliteStatement {
  run(...params: unknown[]): unknown;
}

export interface TestSqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): TestSqliteStatement;
  close(): void;
}

interface NodeSqliteModule {
  DatabaseSync: new (file: string) => TestSqliteDatabase;
}

const require = createRequire(import.meta.url);

/** Opens a temporary SQLite database via Node 22's built-in `node:sqlite`, compatible with `@types/node` 20. */
export function openTestDatabase(file: string): TestSqliteDatabase {
  const sqlite = require("node:sqlite") as NodeSqliteModule;
  return new sqlite.DatabaseSync(file);
}
