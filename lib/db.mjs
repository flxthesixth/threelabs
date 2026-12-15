// Additive column migrations: adds a column only when the table does not have it yet.
export function addColumns(db, table, columns) {
  const existing = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(x => x.name));
  for (const [column, type] of Object.entries(columns)) if (!existing.has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
}

export const audit = (db, actor, action, target) => db.prepare('INSERT INTO audit(actor,action,target) VALUES(?,?,?)').run(actor, action, target);

// Finds a project by name or creates it, and returns its id.
export function projectId(db, name) {
  db.prepare('INSERT INTO projects(name) VALUES(?) ON CONFLICT(name) DO NOTHING').run(name);
  return db.prepare('SELECT id FROM projects WHERE name=?').get(name).id;
}
