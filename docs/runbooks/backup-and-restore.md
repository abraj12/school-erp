# Backup and restore

The database is the only thing that cannot be rebuilt from this repository. Uploaded files live in S3 and need their own bucket versioning.

## What a complete backup is

Two files. A database dump alone **will not restore**, because the schema grants permissions to a role (`erp_app`) and roles belong to the PostgreSQL server, not to a database.

1. Roles:

   ```sh
   pg_dumpall -h "$HOST" -U "$ADMIN_USER" --roles-only --no-role-passwords -f roles.sql
   ```

2. The database:

   ```sh
   pg_dump -h "$HOST" -U "$ADMIN_USER" -d "$DATABASE" -Fc -f erp.dump
   ```

Keep them together. They contain children's personal data: encrypt them, and store them nowhere a laptop backup or a shared drive would pick them up.

The `FIELD_ENCRYPTION_KEY` is **not** in either file. Medical records, bank details and two-step sign-in secrets are unreadable without it. Store it separately from the backups, and make sure it cannot be lost.

## Restoring

Into a new, empty database server:

```sh
psql -h "$HOST" -U "$ADMIN_USER" -d postgres -f roles.sql
```

```sh
createdb -h "$HOST" -U "$ADMIN_USER" erp
```

```sh
pg_restore -h "$HOST" -U "$ADMIN_USER" -d erp --no-owner --exit-on-error erp.dump
```

Then set passwords for the roles (they are deliberately not in `roles.sql`), point the application at the new database with the same `FIELD_ENCRYPTION_KEY`, and check:

- someone can sign in with their two-step code (proves the encryption key is right)
- **Accounts → month-end checks** agree (proves the books came back whole)
- **Audit log** reports no tampering (proves the hash chain is intact)

## The drill

```powershell
node infra/backup/restore-drill.mjs
```

It applies every migration to a throwaway database, adds rows, backs it up as above, restores it into a second one and compares every table row for row. It takes about two minutes and needs only Docker. Run it after any migration that adds roles, extensions or grants, and at least once a term.

| Date | Result |
|---|---|
| 17 Dec 2026 | Passed. 205 tables identical. The first attempt failed without `roles.sql`, which is why step 1 above exists |

## Not covered

Scheduling, encryption at rest, off-site copies and point-in-time recovery depend on where the system is hosted and have not been set up. See `infra/aws/staging.md`.
