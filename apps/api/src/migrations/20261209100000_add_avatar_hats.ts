import type { MigrationBuilder } from 'node-pg-migrate';

// New Year avatar hats: the hat an account wears and the one marked with the
// heart sit on the user row (every profile read already has it); the hats an
// account earned by a rule are one row each.
export function up(pgm: MigrationBuilder): void {
  pgm.sql(`
    SET LOCAL lock_timeout = '5s';

    ALTER TABLE users
      ADD COLUMN hat_worn text CONSTRAINT users_hat_worn_known CHECK (hat_worn IN ('santa', 'knit', 'party', 'antlers', 'midnight')),
      ADD COLUMN hat_heart text CONSTRAINT users_hat_heart_known CHECK (hat_heart IN ('santa', 'knit', 'party', 'antlers', 'midnight'));

    CREATE TABLE user_hat_earnings (
      user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      hat text NOT NULL CHECK (hat IN ('party', 'antlers', 'midnight')),
      earned_at timestamptz NOT NULL DEFAULT current_timestamp,
      PRIMARY KEY (user_id, hat)
    );
  `);
}

export function down(pgm: MigrationBuilder): void {
  pgm.sql(`
    SET LOCAL lock_timeout = '5s';

    DROP TABLE IF EXISTS user_hat_earnings;
    ALTER TABLE users DROP COLUMN IF EXISTS hat_heart, DROP COLUMN IF EXISTS hat_worn;
  `);
}
