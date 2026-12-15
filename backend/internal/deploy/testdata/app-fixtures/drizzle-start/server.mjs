import { createServer } from "node:http"
import pg from "pg"

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })

createServer(async (_request, response) => {
  const { rows } = await pool.query("select count(*)::int as notes from notes")
  response.end(`notes: ${rows[0].notes}\n`)
}).listen(Number(process.env.PORT || 3000), () => console.log("listening"))
