import mysql from 'mysql2/promise';

import { existsSync, readFileSync } from 'node:fs';

const envFile = process.env.ENV_FILE || '.env';
if (existsSync(envFile)) process.loadEnvFile(envFile);

export const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  charset: 'utf8mb4',
  dateStrings: true,
  connectionLimit: 5,
  serverPublicKey: process.env.DB_SERVER_PUBLIC_KEY_FILE ? readFileSync(process.env.DB_SERVER_PUBLIC_KEY_FILE) : undefined,
});

export async function query(sql, values = [], db = pool) {
  const [rows] = await db.execute(sql, values);
  return rows;
}

export async function transaction(work) {
  const db = await pool.getConnection();
  try {
    await db.beginTransaction();
    const result = await work(db);
    await db.commit();
    return result;
  } catch (error) {
    await db.rollback();
    throw error;
  } finally {
    db.release();
  }
}
