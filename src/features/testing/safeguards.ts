import type { PrismaClient } from "@prisma/client";

/**
 * The testing database's own safeguards, kept in a schema of their own so no page, reset or migration touches them.
 * They exist only there: production never gets this schema. Used by the build script as well, so nothing here may
 * depend on the web server.
 *
 * - The database's mark cannot be changed or removed, by any page, API or SQL of the app.
 * - One simulator at a time: each has its own token, and one that was replaced can no longer write.
 * - While the dummy company is incomplete, nobody but the simulator can write.
 * - What the simulator writes is recorded until its step is finished, so an interrupted step is taken back exactly,
 *   and only what the simulator itself wrote.
 * - Times the database fills in by itself get the simulated moment while they are written, on the simulator's rows only.
 */
export const IDENTITY_KEY = "testing.identity";
export const TESTING_IDENTITY = "sales-planning-testing";
export const SIMULATOR = "testing-simulator:";
/** Raised whenever the SQL below changes. */
const VERSION = 1;
type Db = Pick<PrismaClient, "$executeRawUnsafe" | "$queryRawUnsafe">;

const TABLES = `
CREATE SCHEMA IF NOT EXISTS testing_workspace;
CREATE TABLE IF NOT EXISTS testing_workspace.operation (
  one boolean PRIMARY KEY DEFAULT true CHECK (one),
  token text, kind text, expires timestamptz NOT NULL DEFAULT 'epoch',
  shift double precision NOT NULL DEFAULT 0, since timestamptz NOT NULL DEFAULT 'epoch',
  recording boolean NOT NULL DEFAULT false, undoing boolean NOT NULL DEFAULT false, building boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 0
);
INSERT INTO testing_workspace.operation DEFAULT VALUES ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS testing_workspace.journal (n bigserial PRIMARY KEY, tab text NOT NULL, op "char" NOT NULL, key jsonb NOT NULL, before jsonb, after jsonb);
CREATE INDEX IF NOT EXISTS journal_made ON testing_workspace.journal (tab, key) WHERE op = 'I';
`;

const FUNCTIONS = `
CREATE OR REPLACE FUNCTION testing_workspace.keep_mark() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'The Testing Workspace mark cannot be changed or removed';
END $$;

CREATE OR REPLACE FUNCTION testing_workspace.gate() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE me text := current_setting('application_name', true); o record;
BEGIN
  SELECT token, building INTO o FROM testing_workspace.operation;
  IF left(me, 18) = '${SIMULATOR}' THEN
    IF o.token IS DISTINCT FROM substr(me, 19) THEN RAISE EXCEPTION 'TESTING_OPERATION_REPLACED'; END IF;
  ELSIF o.building THEN RAISE EXCEPTION 'TESTING_BUILD_RUNNING';
  END IF;
  RETURN NULL;
END $$;

-- Arguments: the table's time columns; "+" in front of one that carries a time zone.
CREATE OR REPLACE FUNCTION testing_workspace.backdate() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o record; col text; zoned boolean; is_new boolean := TG_OP = 'INSERT'; now_row jsonb; old_row jsonb; found jsonb := '{}'; t timestamptz;
BEGIN
  SELECT shift, since INTO o FROM testing_workspace.operation;
  IF abs(o.shift) < 60000 THEN RETURN NEW; END IF;
  now_row := to_jsonb(NEW);
  IF NOT is_new THEN old_row := to_jsonb(OLD); END IF;
  FOREACH col IN ARRAY TG_ARGV LOOP
    zoned := left(col, 1) = '+'; col := ltrim(col, '+');
    CONTINUE WHEN now_row->>col IS NULL OR (NOT is_new AND now_row->col = old_row->col);
    t := CASE WHEN zoned THEN (now_row->>col)::timestamptz ELSE (now_row->>col)::timestamp AT TIME ZONE 'UTC' END;
    -- Only a time that is "now" on the real clock was filled in by itself; every other one was chosen by the app.
    IF t BETWEEN o.since - interval '2 seconds' AND clock_timestamp() + interval '2 seconds' THEN
      t := t + o.shift * interval '1 millisecond';
      found := found || jsonb_build_object(col, CASE WHEN zoned THEN to_jsonb(t) ELSE to_jsonb(t AT TIME ZONE 'UTC') END);
    END IF;
  END LOOP;
  IF found <> '{}' THEN NEW := jsonb_populate_record(NEW, found); END IF;
  RETURN NEW;
END $$;

-- Arguments: the table's key columns.
CREATE OR REPLACE FUNCTION testing_workspace.record() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o record; old_row jsonb; new_row jsonb; id jsonb := '{}'; was jsonb := '{}'; made jsonb := '{}'; col text;
BEGIN
  SELECT recording, undoing INTO o FROM testing_workspace.operation;
  IF o.undoing THEN
    -- A row somebody else made may never disappear together with a row that is taken back.
    IF TG_OP = 'DELETE' THEN
      old_row := to_jsonb(OLD);
      FOREACH col IN ARRAY TG_ARGV LOOP id := id || jsonb_build_object(col, old_row->col); END LOOP;
      IF NOT EXISTS (SELECT 1 FROM testing_workspace.journal WHERE tab = TG_TABLE_NAME AND op = 'I' AND key = id) THEN RAISE EXCEPTION 'TESTING_KEEP_ROW'; END IF;
    END IF;
    RETURN NULL;
  END IF;
  IF NOT o.recording THEN RETURN NULL; END IF;
  IF TG_OP <> 'INSERT' THEN old_row := to_jsonb(OLD); END IF;
  IF TG_OP <> 'DELETE' THEN new_row := to_jsonb(NEW); END IF;
  FOREACH col IN ARRAY TG_ARGV LOOP id := id || jsonb_build_object(col, coalesce(new_row, old_row)->col); END LOOP;
  IF TG_OP = 'UPDATE' THEN
    SELECT coalesce(jsonb_object_agg(k, old_row->k), '{}'), coalesce(jsonb_object_agg(k, new_row->k), '{}') INTO was, made FROM jsonb_object_keys(new_row) k WHERE old_row->k IS DISTINCT FROM new_row->k;
    IF made = '{}' THEN RETURN NULL; END IF;
  END IF;
  INSERT INTO testing_workspace.journal (tab, op, key, before, after) VALUES (TG_TABLE_NAME, left(TG_OP, 1)::"char", id, CASE TG_OP WHEN 'DELETE' THEN old_row WHEN 'UPDATE' THEN was END, CASE TG_OP WHEN 'UPDATE' THEN made END);
  RETURN NULL;
END $$;

-- Takes back everything recorded, newest first. A value or row somebody else has changed since is left as it is.
CREATE OR REPLACE FUNCTION testing_workspace.undo() RETURNS integer LANGUAGE plpgsql AS $$
DECLARE r record; guarded text[]; g text; kept integer := 0; sets text; same text;
BEGIN
  SELECT array_agg(DISTINCT c.relname::text) INTO guarded FROM pg_trigger x JOIN pg_class c ON c.oid = x.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE NOT x.tgisinternal AND n.nspname = current_schema() AND left(x.tgname, 8) <> 'testing_' AND c.relname IN (SELECT DISTINCT tab FROM testing_workspace.journal);
  -- History tables refuse every change; their own guard rests while the simulator's unfinished rows are taken back.
  FOR g, same IN SELECT c.relname, x.tgname FROM pg_trigger x JOIN pg_class c ON c.oid = x.tgrelid WHERE c.relname = ANY(coalesce(guarded, '{}')) AND NOT x.tgisinternal AND left(x.tgname, 8) <> 'testing_' LOOP
    EXECUTE format('ALTER TABLE %I DISABLE TRIGGER %I', g, same);
  END LOOP;
  UPDATE testing_workspace.operation SET undoing = true, recording = false, shift = 0;
  FOR r IN SELECT * FROM testing_workspace.journal ORDER BY n DESC LOOP
    SELECT string_agg(format('t.%1$I = k.%1$I', k), ' AND ') INTO same FROM jsonb_object_keys(r.key) k;
    BEGIN
      IF r.op = 'I' THEN
        EXECUTE format('DELETE FROM %1$I t USING jsonb_populate_record(NULL::%1$I, $1) k WHERE %2$s', r.tab, same) USING r.key;
      ELSIF r.op = 'U' THEN
        SELECT string_agg(format('%1$I = CASE WHEN t.%1$I IS NOT DISTINCT FROM a.%1$I THEN b.%1$I ELSE t.%1$I END', k), ', ') INTO sets FROM jsonb_object_keys(r.after) k;
        EXECUTE format('UPDATE %1$I t SET %2$s FROM jsonb_populate_record(NULL::%1$I, $1) k, jsonb_populate_record(NULL::%1$I, $2) b, jsonb_populate_record(NULL::%1$I, $3) a WHERE %3$s', r.tab, sets, same) USING r.key, r.before, r.after;
      ELSE
        EXECUTE format('INSERT INTO %1$I SELECT * FROM jsonb_populate_record(NULL::%1$I, $1) ON CONFLICT DO NOTHING', r.tab) USING r.before;
      END IF;
    EXCEPTION WHEN foreign_key_violation OR unique_violation OR raise_exception THEN kept := kept + 1;
    END;
  END LOOP;
  FOR g, same IN SELECT c.relname, x.tgname FROM pg_trigger x JOIN pg_class c ON c.oid = x.tgrelid WHERE c.relname = ANY(coalesce(guarded, '{}')) AND NOT x.tgisinternal AND left(x.tgname, 8) <> 'testing_' LOOP
    EXECUTE format('ALTER TABLE %I ENABLE TRIGGER %I', g, same);
  END LOOP;
  DELETE FROM testing_workspace.journal;
  UPDATE testing_workspace.operation SET undoing = false;
  RETURN kept;
END $$;
`;

/** Puts the three small triggers on every table that lacks them: a new version of the app may have added tables. */
const TRIGGERS = `
DO $$
DECLARE t record; keys text; times text;
BEGIN
  FOR t IN SELECT c.oid, c.relname::text AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = current_schema() AND c.relkind = 'r' AND left(c.relname, 1) <> '_' LOOP
    SELECT string_agg(quote_literal(a.attname), ', ') INTO keys FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey) WHERE i.indrelid = t.oid AND i.indisprimary;
    SELECT string_agg(quote_literal(CASE WHEN a.atttypid = 'timestamptz'::regtype THEN '+' ELSE '' END || a.attname), ', ') INTO times FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.atttypid IN ('timestamp'::regtype, 'timestamptz'::regtype);
    EXECUTE format('DROP TRIGGER IF EXISTS testing_gate ON %1$I; DROP TRIGGER IF EXISTS testing_backdate ON %1$I; DROP TRIGGER IF EXISTS testing_record ON %1$I', t.name);
    -- Settings stay writable during a build: the owner's sign-in and the build's own progress live there.
    IF t.name <> 'SystemSetting' THEN
      EXECUTE format('CREATE TRIGGER testing_gate BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH STATEMENT EXECUTE FUNCTION testing_workspace.gate()', t.name);
    END IF;
    IF times IS NOT NULL THEN
      EXECUTE format('CREATE TRIGGER testing_backdate BEFORE INSERT OR UPDATE ON %I FOR EACH ROW WHEN (left(current_setting(''application_name'', true), 18) = ''${SIMULATOR}'') EXECUTE FUNCTION testing_workspace.backdate(%s)', t.name, times);
    END IF;
    IF keys IS NULL THEN RAISE EXCEPTION 'Table % has no key', t.name; END IF;
    EXECUTE format('CREATE TRIGGER testing_record AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW WHEN (left(current_setting(''application_name'', true), 18) = ''${SIMULATOR}'') EXECUTE FUNCTION testing_workspace.record(%s)', t.name, keys);
  END LOOP;
  DROP TRIGGER IF EXISTS testing_mark ON "SystemSetting"; DROP TRIGGER IF EXISTS testing_mark_all ON "SystemSetting";
  CREATE TRIGGER testing_mark BEFORE UPDATE OR DELETE ON "SystemSetting" FOR EACH ROW WHEN (OLD."key" = '${IDENTITY_KEY}') EXECUTE FUNCTION testing_workspace.keep_mark();
  CREATE TRIGGER testing_mark_all BEFORE TRUNCATE ON "SystemSetting" FOR EACH STATEMENT EXECUTE FUNCTION testing_workspace.keep_mark();
END $$
`;

/** Every statement on its own: a prepared statement may hold only one. */
const statements = (sql: string) => sql.split(/;\s*\n(?=CREATE |INSERT |-- )/).map((s) => s.trim().replace(/;$/, "")).filter(Boolean);

/** Whether the safeguards are complete: this version of them, on every table there is now. */
export async function safeguarded(db: Db): Promise<boolean> {
  const [there] = await db.$queryRawUnsafe<{ ok: boolean }[]>(`SELECT to_regclass('testing_workspace.operation') IS NOT NULL AS ok`);
  if (!there?.ok) return false;
  const [state] = await db.$queryRawUnsafe<{ version: number; missing: number }[]>(`SELECT o.version, (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema() AND c.relkind = 'r' AND left(c.relname, 1) <> '_' AND NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = c.oid AND t.tgname = 'testing_record')) AS missing FROM testing_workspace.operation o`);
  return state?.version === VERSION && state.missing === 0;
}
/** Adds or renews the safeguards. Safe to repeat. Only ever called for a database that carries the testing mark. */
export async function safeguard(db: Db) {
  for (const sql of [...statements(TABLES), ...statements(FUNCTIONS), TRIGGERS]) await db.$executeRawUnsafe(sql);
  await db.$executeRawUnsafe(`UPDATE testing_workspace.operation SET version = ${VERSION}`);
}

export type DatabaseState = { kind: "MARKED" } | { kind: "NEW" } | { kind: "REFUSED"; why: string };
/** What this database is, read without changing anything. New means: no tables at all, or tables that hold no company. */
export async function databaseState(db: Db): Promise<DatabaseState> {
  const tables = new Set((await db.$queryRawUnsafe<{ name: string }[]>(`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'`)).map((t) => t.name));
  if (tables.size === 0) return { kind: "NEW" };
  if (!tables.has("_prisma_migrations")) return { kind: "REFUSED", why: "it holds tables that do not belong to this app" };
  if (tables.has("SystemSetting")) {
    const [mark] = await db.$queryRawUnsafe<{ value: string }[]>(`SELECT "value" FROM "SystemSetting" WHERE "key" = '${IDENTITY_KEY}'`);
    if (mark?.value === TESTING_IDENTITY) return { kind: "MARKED" };
    if (mark) return { kind: "REFUSED", why: "its testing mark belongs to something else" };
  }
  // Tables from an earlier, unfinished set-up are fine; anything that looks like a company is not.
  for (const name of ["User", "Dealer", "SeasonPlan", "RecoveryPlan", "AuditLog", "TallyConnection"].filter((n) => tables.has(n))) {
    const [row] = await db.$queryRawUnsafe<{ some: boolean }[]>(`SELECT EXISTS (SELECT 1 FROM "${name}") AS some`);
    if (row?.some) return { kind: "REFUSED", why: `it already holds data ("${name}") and is not marked as the Testing Workspace` };
  }
  return { kind: "NEW" };
}
/** Marks a new database and turns the safeguards on. */
export async function markDatabase(db: Db) {
  await db.$executeRawUnsafe(`INSERT INTO "SystemSetting" ("id", "key", "value", "updatedAt") VALUES ('testing-identity', '${IDENTITY_KEY}', '${TESTING_IDENTITY}', CURRENT_TIMESTAMP) ON CONFLICT ("key") DO NOTHING`);
  await safeguard(db);
}
