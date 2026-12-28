import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { MIGRATIONS } from "../src/db.ts";

it("moves from MITOC Trips to the gear DB, and signs everybody out", () => {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  for (const sql of MIGRATIONS.slice(0, 3)) db.exec(sql);
  const user = db.prepare(
    "INSERT INTO users (id, trips_id, email, name, geardb_person_id, created_at) VALUES (?, ?, ?, 'x', ?, 'x')",
  );
  user.run(1, 11, "first@example.com", 7);
  user.run(2, 12, "same-person@example.com", 7);
  user.run(3, 13, "never-approved@example.com", null);
  user.run(4, 14, "other@example.com", 8);
  const request = db.prepare(
    `INSERT INTO requests (id, user_id, status, hold_start, hold_end, input, details, created_at, updated_at)
     VALUES (?, ?, 'approved', 'x', 'x', '{}', '{}', 'x', 'x')`,
  );
  for (const id of [1, 2, 3, 4]) request.run(id, id);
  db.exec(`
    INSERT INTO admin_addresses VALUES ('admin@example.com', 2);
    INSERT INTO sessions VALUES ('s', 1, 'x');
    INSERT INTO login_tokens VALUES ('l', 1, 'x', 'x', NULL);
    INSERT INTO credentials (service, token, updated_by, updated_at) VALUES ('trips', 't', 'x', 'x'), ('geardb', 'g', 'x', 'x');
  `);

  for (const sql of MIGRATIONS.slice(3)) db.exec(sql);

  const column = (sql: string) => db.prepare(sql).pluck().all();
  expect(column("SELECT service FROM credentials")).toEqual(["geardb"]);
  expect(column("SELECT count(*) FROM sessions UNION ALL SELECT count(*) FROM login_tokens")).toEqual([0, 0]);
  expect(column("SELECT geardb_person_id FROM users ORDER BY id")).toEqual([7, null, null, 8]);
  expect(column("SELECT count(trips_id) FROM users")).toEqual([0]);
  expect(column("SELECT user_id FROM requests ORDER BY id")).toEqual([1, 1, 3, 4]);
  expect(column("SELECT user_id FROM admin_addresses")).toEqual([1]);
});
