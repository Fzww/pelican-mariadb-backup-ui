const express = require("express");
const cron = require("node-cron");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const zlib = require("zlib");

const app = express();

const PORT = Number(process.env.SERVER_PORT || process.env.PORT || 3000);
const TZ = process.env.TZ || "Europe/Paris";

const DB_HOST = process.env.DB_HOST || "127.0.0.1";
const DB_PORT = process.env.DB_PORT || "3306";
const DB_USER = process.env.DB_USER || "backup_pelican";
const DB_PASSWORD = process.env.DB_PASSWORD || "";
const DB_NAMES = process.env.DB_NAMES || "ALL";

const BACKUP_DIR = process.env.BACKUP_DIR || "/home/container/backups";
const BACKUP_CRON = process.env.BACKUP_CRON || "0 */6 * * *";
const RETENTION_DAYS = Number(process.env.RETENTION_DAYS || 7);
const RETENTION_COUNT = Number(process.env.RETENTION_COUNT || 48);
const DUMP_BIN = process.env.DUMP_BIN || "mariadb-dump";

const ADMIN_USER = process.env.ADMIN_USER || "admin";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "changeme";

fs.mkdirSync(BACKUP_DIR, { recursive: true });

app.use(express.urlencoded({ extended: true }));

function auth(req, res, next) {
  const header = req.headers.authorization || "";
  const encoded = header.split(" ")[1] || "";
  const decoded = Buffer.from(encoded, "base64").toString();
  const [user, pass] = decoded.split(":");

  if (user === ADMIN_USER && pass === ADMIN_PASSWORD) {
    return next();
  }

  res.setHeader("WWW-Authenticate", 'Basic realm="Backup UI"');
  return res.status(401).send("Authentification requise");
}

app.use(auth);

function safeName(name) {
  return /^[a-zA-Z0-9_.-]+\.sql\.gz$/.test(name);
}

function getBackups() {
  return fs.readdirSync(BACKUP_DIR)
    .filter(file => file.endsWith(".sql.gz"))
    .map(file => {
      const fullPath = path.join(BACKUP_DIR, file);
      const stat = fs.statSync(fullPath);
      return {
        name: file,
        size: stat.size,
        created: stat.mtime
      };
    })
    .sort((a, b) => b.created - a.created);
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(2)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function cleanupBackups() {
  const backups = getBackups();
  const now = Date.now();
  const maxAge = RETENTION_DAYS * 24 * 60 * 60 * 1000;

  backups.forEach((backup, index) => {
    const tooOld = RETENTION_DAYS > 0 && now - backup.created.getTime() > maxAge;
    const tooMany = RETENTION_COUNT > 0 && index >= RETENTION_COUNT;

    if (tooOld || tooMany) {
      fs.unlinkSync(path.join(BACKUP_DIR, backup.name));
      console.log(`[cleanup] deleted ${backup.name}`);
    }
  });
}

function runBackup() {
  return new Promise((resolve, reject) => {
    const date = new Date();
    const stamp = date.toISOString().replace(/[:.]/g, "-");
    const dbLabel = DB_NAMES === "ALL" ? "all-databases" : DB_NAMES.replace(/[, ]+/g, "_");
    const filename = `${dbLabel}_${stamp}.sql.gz`;
    const outputPath = path.join(BACKUP_DIR, filename);

    const args = [
      `--host=${DB_HOST}`,
      `--port=${DB_PORT}`,
      `--user=${DB_USER}`,
      "--protocol=TCP",
      "--single-transaction",
      "--quick",
      "--routines",
      "--events",
      "--triggers",
      "--hex-blob",
      "--default-character-set=utf8mb4",
      "--no-tablespaces"
    ];

    if (DB_NAMES === "ALL") {
      args.push("--all-databases");
    } else {
      args.push("--databases", ...DB_NAMES.split(",").map(s => s.trim()).filter(Boolean));
    }

    console.log(`[backup] starting ${filename}`);

    const dump = spawn(DUMP_BIN, args, {
      env: {
        ...process.env,
        MYSQL_PWD: DB_PASSWORD
      }
    });

    const gzip = zlib.createGzip({ level: 9 });
    const output = fs.createWriteStream(outputPath);

    let stderr = "";

    dump.stderr.on("data", data => {
      stderr += data.toString();
    });

    dump.stdout.pipe(gzip).pipe(output);

    dump.on("error", err => {
      reject(err);
    });

    dump.on("close", code => {
      if (code !== 0) {
        if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
        return reject(new Error(stderr || `mariadb-dump exit code ${code}`));
      }

      cleanupBackups();
      console.log(`[backup] completed ${filename}`);
      resolve(filename);
    });
  });
}

app.get("/", (req, res) => {
  const backups = getBackups();

  const rows = backups.map(b => `
    <tr>
      <td>${b.name}</td>
      <td>${formatSize(b.size)}</td>
      <td>${b.created.toLocaleString("fr-FR", { timeZone: TZ })}</td>
      <td>
        <a href="/download/${encodeURIComponent(b.name)}">Télécharger</a>
        <form method="POST" action="/delete/${encodeURIComponent(b.name)}" style="display:inline">
          <button type="submit" onclick="return confirm('Supprimer ce backup ?')">Supprimer</button>
        </form>
      </td>
    </tr>
  `).join("");

  res.send(`
    <!doctype html>
    <html lang="fr">
    <head>
      <meta charset="utf-8">
      <title>MariaDB Backup UI</title>
      <style>
        body { font-family: Arial, sans-serif; background:#111827; color:#e5e7eb; padding:30px; }
        h1 { margin-bottom: 5px; }
        .card { background:#1f2937; border-radius:12px; padding:20px; margin:20px 0; }
        table { width:100%; border-collapse:collapse; }
        th, td { padding:12px; border-bottom:1px solid #374151; text-align:left; }
        a { color:#60a5fa; }
        button { background:#2563eb; color:white; border:0; border-radius:8px; padding:8px 12px; cursor:pointer; }
        button.danger { background:#dc2626; }
        code { background:#374151; padding:2px 5px; border-radius:5px; }
      </style>
    </head>
    <body>
      <h1>MariaDB / MySQL Backup UI</h1>
      <p>Timezone: <code>${TZ}</code> | Cron: <code>${BACKUP_CRON}</code> | DB: <code>${DB_NAMES}</code></p>

      <div class="card">
        <form method="POST" action="/backup">
          <button type="submit">Créer une sauvegarde maintenant</button>
        </form>
      </div>

      <div class="card">
        <h2>Backups</h2>
        <table>
          <thead>
            <tr>
              <th>Fichier</th>
              <th>Taille</th>
              <th>Date</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>${rows || '<tr><td colspan="4">Aucun backup</td></tr>'}</tbody>
        </table>
      </div>
    </body>
    </html>
  `);
});

app.post("/backup", async (req, res) => {
  try {
    await runBackup();
    res.redirect("/");
  } catch (err) {
    res.status(500).send(`<pre>${String(err.message || err)}</pre><p><a href="/">Retour</a></p>`);
  }
});

app.get("/download/:name", (req, res) => {
  const name = req.params.name;
  if (!safeName(name)) return res.status(400).send("Nom invalide");

  const file = path.join(BACKUP_DIR, name);
  if (!fs.existsSync(file)) return res.status(404).send("Fichier introuvable");

  res.download(file);
});

app.post("/delete/:name", (req, res) => {
  const name = req.params.name;
  if (!safeName(name)) return res.status(400).send("Nom invalide");

  const file = path.join(BACKUP_DIR, name);
  if (fs.existsSync(file)) fs.unlinkSync(file);

  res.redirect("/");
});

cron.schedule(BACKUP_CRON, async () => {
  try {
    await runBackup();
  } catch (err) {
    console.error("[backup] failed:", err.message || err);
  }
}, {
  timezone: TZ
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Backup UI listening on 0.0.0.0:${PORT}`);
  console.log(`Timezone: ${TZ}`);
  console.log(`Cron: ${BACKUP_CRON}`);
});