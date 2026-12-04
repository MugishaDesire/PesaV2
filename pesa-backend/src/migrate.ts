// npm run migrate  - creates the tables (safe to repeat)
import "dotenv/config";
import { readFileSync } from "node:fs";
import { Pool } from "pg";

const sql = readFileSync(new URL("./schema.sql", import.meta.url), "utf8");
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
await pool.query(sql);
await pool.end();
console.log("Database is ready.");
