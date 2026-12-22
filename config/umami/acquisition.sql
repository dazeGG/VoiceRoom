-- Apply as the Umami database owner after Umami 3.5.1 has migrated its schema.
-- Reapply after upgrades or a restore, before starting collection.
BEGIN;

CREATE SCHEMA IF NOT EXISTS voice_room_analytics;
REVOKE ALL ON SCHEMA voice_room_analytics FROM PUBLIC;

CREATE TABLE IF NOT EXISTS voice_room_analytics.site (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  website_id uuid NOT NULL UNIQUE,
  tracking_since date NOT NULL
);

CREATE TABLE IF NOT EXISTS voice_room_analytics.frozen_day (
  day date PRIMARY KEY,
  calculated_at timestamptz NOT NULL DEFAULT current_timestamp
);

CREATE TABLE IF NOT EXISTS voice_room_analytics.frozen_acquisition (
  day date NOT NULL REFERENCES voice_room_analytics.frozen_day (day),
  source text NOT NULL CHECK (source IN ('direct', 'internal', 'search', 'social', 'other')),
  pageviews bigint NOT NULL,
  visits bigint NOT NULL,
  download_clicks bigint NOT NULL,
  download_visits bigint NOT NULL,
  browser_clicks bigint NOT NULL,
  browser_visits bigint NOT NULL,
  PRIMARY KEY (day, source)
);

-- Append these in the same order as live_acquisition for existing installations.
ALTER TABLE voice_room_analytics.frozen_acquisition
  ADD COLUMN IF NOT EXISTS create_room_clicks bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS create_room_visits bigint NOT NULL DEFAULT 0;

CREATE OR REPLACE VIEW voice_room_analytics.coverage AS
SELECT tracking_since::text AS tracking_since FROM voice_room_analytics.site;

CREATE OR REPLACE VIEW voice_room_analytics.live_acquisition AS
WITH events AS (
  SELECT
    (event.created_at AT TIME ZONE 'Europe/Moscow')::date AS day,
    event.visit_id,
    event.event_id,
    event.created_at,
    event.event_type,
    event.event_name,
    CASE
      WHEN event.tag IN ('direct', 'internal', 'search', 'social') THEN event.tag
      ELSE 'other'
    END AS source
  FROM public.website_event event
  JOIN voice_room_analytics.site site ON site.website_id = event.website_id
  WHERE event.event_type = 1 OR (event.event_type = 2 AND event.event_name IN ('download', 'open_in_browser', 'create_room'))
), visits AS (
  SELECT day, visit_id,
    (array_agg(source ORDER BY (event_type = 1) DESC, created_at, event_id))[1] AS source,
    count(*) FILTER (WHERE event_type = 1) AS pageviews,
    count(*) FILTER (WHERE event_name = 'download') AS download_clicks,
    count(*) FILTER (WHERE event_name = 'open_in_browser') AS browser_clicks,
    count(*) FILTER (WHERE event_name = 'create_room') AS create_room_clicks
  FROM events GROUP BY day, visit_id
)
SELECT day, source,
  sum(pageviews)::bigint AS pageviews,
  count(*) AS visits,
  sum(download_clicks)::bigint AS download_clicks,
  count(*) FILTER (WHERE download_clicks > 0) AS download_visits,
  sum(browser_clicks)::bigint AS browser_clicks,
  count(*) FILTER (WHERE browser_clicks > 0) AS browser_visits,
  sum(create_room_clicks)::bigint AS create_room_clicks,
  count(*) FILTER (WHERE create_room_clicks > 0) AS create_room_visits
FROM visits GROUP BY day, source;

CREATE OR REPLACE VIEW voice_room_analytics.acquisition AS
SELECT * FROM voice_room_analytics.frozen_acquisition
UNION ALL
SELECT live.* FROM voice_room_analytics.live_acquisition live
WHERE NOT EXISTS (SELECT 1 FROM voice_room_analytics.frozen_day frozen WHERE frozen.day = live.day);

CREATE OR REPLACE FUNCTION voice_room_analytics.guard_event_delete()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF OLD.created_at < current_timestamp - interval '2160 hours'
     AND NOT EXISTS (
       SELECT 1 FROM voice_room_analytics.frozen_day
       WHERE day = (OLD.created_at AT TIME ZONE 'Europe/Moscow')::date
     ) THEN
    RAISE EXCEPTION 'Freeze Umami acquisition before deleting expired event detail';
  END IF;
  RETURN OLD;
END;
$$;

CREATE OR REPLACE TRIGGER voice_room_guard_umami_event_delete
BEFORE DELETE ON public.website_event FOR EACH ROW
EXECUTE FUNCTION voice_room_analytics.guard_event_delete();

-- Retire the previous unbounded entry point. The host timer calls retain().
DROP FUNCTION IF EXISTS voice_room_analytics.purge();

CREATE OR REPLACE FUNCTION voice_room_analytics.retention_batch(run_cutoff timestamptz)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  cutoff constant timestamptz := least(run_cutoff, current_timestamp - interval '2160 hours');
  batch_size constant integer := 5000;
  freeze_day date;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('voice-room:metrics-history'));
  IF NOT EXISTS (SELECT 1 FROM voice_room_analytics.site) THEN
    RAISE EXCEPTION 'Configure the Umami website before running retention';
  END IF;

  SELECT (event.created_at AT TIME ZONE 'Europe/Moscow')::date INTO freeze_day
  FROM public.website_event event
  WHERE event.created_at < cutoff
    AND NOT EXISTS (
      SELECT 1 FROM voice_room_analytics.frozen_day frozen
      WHERE frozen.day = (event.created_at AT TIME ZONE 'Europe/Moscow')::date
    )
  ORDER BY event.created_at
  LIMIT 1;
  IF FOUND THEN
    INSERT INTO voice_room_analytics.frozen_day (day)
    VALUES (freeze_day);
    INSERT INTO voice_room_analytics.frozen_acquisition
    SELECT live.* FROM voice_room_analytics.live_acquisition live WHERE live.day = freeze_day;
    RETURN true;
  END IF;

  -- Delete child detail before its parent. Each step commits at most one batch.
  WITH batch AS MATERIALIZED (
    SELECT data.event_data_id FROM public.event_data data
    WHERE data.created_at < cutoff OR EXISTS (
      SELECT 1 FROM public.website_event event
      WHERE event.event_id = data.website_event_id AND event.created_at < cutoff
    )
    LIMIT batch_size FOR UPDATE
  )
  DELETE FROM public.event_data data USING batch WHERE data.event_data_id = batch.event_data_id;
  IF FOUND THEN RETURN true; END IF;

  WITH batch AS MATERIALIZED (
    SELECT event_id FROM public.website_event WHERE created_at < cutoff
    ORDER BY created_at LIMIT batch_size FOR UPDATE
  )
  DELETE FROM public.website_event event USING batch WHERE event.event_id = batch.event_id;
  IF FOUND THEN RETURN true; END IF;

  WITH batch AS MATERIALIZED (
    SELECT data.session_data_id FROM public.session_data data
    WHERE data.created_at < cutoff OR EXISTS (
      SELECT 1 FROM public.session session WHERE session.session_id = data.session_id AND session.created_at < cutoff
    )
    LIMIT batch_size FOR UPDATE
  )
  DELETE FROM public.session_data data USING batch WHERE data.session_data_id = batch.session_data_id;
  IF FOUND THEN RETURN true; END IF;

  WITH batch AS MATERIALIZED (
    SELECT link.website_id, link.distinct_id, link.session_id FROM public.session_link link
    WHERE link.created_at < cutoff OR EXISTS (
      SELECT 1 FROM public.session session WHERE session.session_id = link.session_id AND session.created_at < cutoff
    )
    LIMIT batch_size FOR UPDATE
  )
  DELETE FROM public.session_link link USING batch
  WHERE (link.website_id, link.distinct_id, link.session_id) = (batch.website_id, batch.distinct_id, batch.session_id);
  IF FOUND THEN RETURN true; END IF;

  WITH batch AS MATERIALIZED (
    SELECT session_id FROM public.session WHERE created_at < cutoff
    ORDER BY created_at LIMIT batch_size FOR UPDATE
  )
  DELETE FROM public.session session USING batch WHERE session.session_id = batch.session_id;
  RETURN FOUND;
END;
$$;

-- Keep transaction control on the invoker side. Only a single bounded step
-- needs the owner's privileges, and its advisory lock releases at every commit.
CREATE OR REPLACE PROCEDURE voice_room_analytics.retain()
LANGUAGE plpgsql AS $$
DECLARE
  cutoff constant timestamptz := current_timestamp - interval '2160 hours';
BEGIN
  WHILE voice_room_analytics.retention_batch(cutoff) LOOP
    COMMIT;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION voice_room_analytics.retention_batch(timestamptz) FROM PUBLIC;
REVOKE ALL ON PROCEDURE voice_room_analytics.retain() FROM PUBLIC;
GRANT USAGE ON SCHEMA voice_room_analytics TO umami_reader, umami_retention;
GRANT SELECT ON voice_room_analytics.coverage, voice_room_analytics.acquisition TO umami_reader;
GRANT EXECUTE ON FUNCTION voice_room_analytics.retention_batch(timestamptz) TO umami_retention;
GRANT EXECUTE ON PROCEDURE voice_room_analytics.retain() TO umami_retention;
COMMIT;
