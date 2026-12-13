import type { MigrationBuilder } from 'node-pg-migrate';

export function up(pgm: MigrationBuilder): void {
  pgm.sql(`
    SET LOCAL lock_timeout = '5s';

    CREATE TABLE promo_codes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      code_hash text NOT NULL UNIQUE CHECK (code_hash ~ '^[0-9a-f]{64}$'),
      reward_kind text NOT NULL CHECK (reward_kind IN ('all_hats')),
      max_redemptions integer CHECK (max_redemptions > 0),
      redemption_count integer NOT NULL DEFAULT 0 CHECK (
        redemption_count >= 0 AND (max_redemptions IS NULL OR redemption_count <= max_redemptions)
      ),
      expires_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT current_timestamp,
      disabled boolean NOT NULL DEFAULT false
    );

    CREATE TABLE promo_redemptions (
      code_id uuid NOT NULL REFERENCES promo_codes(id) ON DELETE CASCADE,
      user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      redeemed_at timestamptz NOT NULL DEFAULT current_timestamp,
      PRIMARY KEY (code_id, user_id)
    );
    CREATE INDEX promo_redemptions_user_id_idx ON promo_redemptions (user_id);

    ALTER TABLE user_hat_earnings
      DROP CONSTRAINT user_hat_earnings_hat_check,
      ADD CONSTRAINT user_hat_earnings_hat_check CHECK (hat IN ('santa', 'knit', 'party', 'antlers', 'midnight'));
  `);
}

export function down(pgm: MigrationBuilder): void {
  pgm.sql(`
    SET LOCAL lock_timeout = '5s';

    DROP TABLE promo_redemptions;
    DROP TABLE promo_codes;

    DELETE FROM user_hat_earnings WHERE hat IN ('santa', 'knit');
    ALTER TABLE user_hat_earnings
      DROP CONSTRAINT user_hat_earnings_hat_check,
      ADD CONSTRAINT user_hat_earnings_hat_check CHECK (hat IN ('party', 'antlers', 'midnight'));
  `);
}
