// The MySQL driver is imported lazily inside the handler so that even a
// missing/broken dependency produces a JSON error instead of a 502 crash.
let mysqlModule;
async function getMysql() {
  if (!mysqlModule) {
    mysqlModule = (await import("mysql2/promise")).default;
  }
  return mysqlModule;
}

function errorResponse(stage, err, status = 500) {
  const body = {
    error: err?.message || String(err),
    stage,
  };
  if (err?.code) body.code = err.code;
  if (err?.errno) body.errno = err.errno;
  if (err?.sqlState) body.sqlState = err.sqlState;
  console.error(`[api] ${stage} failed:`, err);
  return Response.json(body, { status });
}

export default async (req) => {
  const { DB_HOST, DB_PORT, DB_USER, DB_PASS, DB_NAME } = process.env;
  const missing = ["DB_HOST", "DB_USER", "DB_PASS", "DB_NAME"].filter(
    (k) => !process.env[k]
  );
  if (missing.length) {
    return errorResponse(
      "config",
      new Error(`Missing environment variables: ${missing.join(", ")}`)
    );
  }

  // Parse the POST body before opening a connection.
  let name;
  if (req.method === "POST") {
    try {
      ({ name } = await req.json());
    } catch (err) {
      return errorResponse("parse", new Error(`Invalid JSON body: ${err.message}`), 400);
    }
  }

  let mysql;
  try {
    mysql = await getMysql();
  } catch (err) {
    return errorResponse("driver", err);
  }

  let db;
  try {
    // TiDB Cloud Serverless requires TLS; verify the server certificate.
    db = await mysql.createConnection({
      host: DB_HOST.trim(),
      port: Number(DB_PORT || 4000),
      user: DB_USER,
      password: DB_PASS,
      database: DB_NAME,
      connectTimeout: 10000,
      ssl: {
        minVersion: "TLSv1.2",
        rejectUnauthorized: true,
        servername: DB_HOST.trim(),
      },
    });
  } catch (err) {
    return errorResponse("connect", err, 502);
  }

  try {
    if (req.method === "POST") {
      const clean = String(name ?? "").trim().slice(0, 100);
      if (clean) {
        await db.execute("INSERT INTO notes (name) VALUES (?)", [clean]);
      }
    }
    const [rows] = await db.execute(
      "SELECT name, created_at FROM notes ORDER BY id DESC LIMIT 50"
    );
    return Response.json(rows);
  } catch (err) {
    return errorResponse("query", err);
  } finally {
    await db.end().catch(() => {});
  }
};
