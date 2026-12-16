import pg from 'pg';

let owner: pg.Client;
let app: pg.Client;

beforeAll(async () => {
  owner = new pg.Client({ connectionString: process.env.TEST_OWNER_DATABASE_URL });
  app = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await Promise.all([owner.connect(), app.connect()]);
});
afterAll(() => Promise.all([owner.end(), app.end()]));

const audit = (action: string) =>
  app.query(
    `INSERT INTO audit_events (actor_kind, action, entity_type, entity_id, request_id)
     VALUES ('SYSTEM', $1, 'test', uuidv7(), 'req-test') RETURNING seq, prev_hash, row_hash`,
    [action],
  );

test('C-01: a second school profile cannot exist', async () => {
  await expect(
    owner.query(
      `INSERT INTO school_profile (id, name, legal_name, board, address, phone, email)
       VALUES (uuidv7(), 'Other', 'Other', 'CBSE', '{}', '0', 'x@y.test')`,
    ),
  ).rejects.toThrow(/check constraint/);
});

test('C-16: a webhook id is stored once per provider', async () => {
  const q = `INSERT INTO webhook_events (provider, external_id, payload, signature_valid)
             VALUES ('RESEND', 'evt_1', '{}', true)`;
  await app.query(q);
  await expect(app.query(q)).rejects.toThrow(/duplicate key/);
});

test('no table carries a tenant or school id', async () => {
  const r = await owner.query(
    `SELECT table_name FROM information_schema.columns
     WHERE table_schema = 'public' AND column_name IN ('tenant_id', 'school_id')`,
  );
  expect(r.rows).toEqual([]);
});

describe('audit_events', () => {
  test('the database links each row to the previous row hash', async () => {
    const a = (await audit('first')).rows[0];
    const b = (await audit('second')).rows[0];
    expect(a.row_hash).toHaveLength(32);
    expect(b.prev_hash).toEqual(a.row_hash);
    expect(Number(b.seq)).toBeGreaterThan(Number(a.seq));
  });

  test('a caller cannot choose its own hash', async () => {
    const r = await app.query(
      `INSERT INTO audit_events (actor_kind, action, entity_type, entity_id, request_id, row_hash)
       VALUES ('SYSTEM', 'forged', 'test', uuidv7(), 'req', '\\x00') RETURNING row_hash`,
    );
    expect(r.rows[0].row_hash).toHaveLength(32);
  });

  test('the chain verifies, and editing a row as owner breaks it at that row', async () => {
    const { rows } = await audit('to-be-tampered');
    await audit('after');
    expect((await app.query('SELECT audit_chain_first_break() AS seq')).rows[0].seq).toBeNull();
    await owner.query("UPDATE audit_events SET action = 'rewritten' WHERE seq = $1", [rows[0].seq]);
    expect((await app.query('SELECT audit_chain_first_break() AS seq')).rows[0].seq).toBe(
      rows[0].seq,
    );
    await owner.query("UPDATE audit_events SET action = 'to-be-tampered' WHERE seq = $1", [
      rows[0].seq,
    ]);
  });

  test.each(['UPDATE audit_events SET action = $$x$$', 'DELETE FROM audit_events'])(
    'the application role cannot run: %s',
    async (sql) => {
      await expect(app.query(sql)).rejects.toThrow(/permission denied/);
    },
  );

  test('is partitioned, and the application role can request future partitions', async () => {
    await app.query('SELECT ensure_time_partitions(3)');
    const r = await owner.query(
      `SELECT count(*)::int AS n FROM pg_inherits WHERE inhparent = 'audit_events'::regclass`,
    );
    expect(r.rows[0].n).toBeGreaterThanOrEqual(4);
  });
});
