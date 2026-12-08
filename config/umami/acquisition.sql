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
  WHERE event.event_type = 1 OR (event.event_type = 2 AND event.event_name IN ('download', 'open_in_browser'))
), visits AS (
  SELECT day, visit_id,
    (array_agg(source ORDER BY (event_type = 1) DESC, created_at, event_id))[1] AS source,
    count(*) FILTER (WHERE event_type = 1) AS pageviews,
    count(*) FILTER (WHERE event_name = 'download') AS download_clicks,
    count(*) FILTER (WHERE event_name = 'open_in_browser') AS browser_clicks
  FROM events GROUP BY day, visit_id
)
SELECT day, source,
  sum(pageviews)::bigint AS pageviews,
  count(*) AS visits,
  sum(download_clicks)::bigint AS download_clicks,
  count(*) FILTER (WHERE download_clicks > 0) AS download_visits,
  sum(browser_clicks)::bigint AS browser_clicks,
  count(*) FILTER (WHERE browser_clicks > 0) AS browser_visits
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

CREATE OR REPLACE FUNCTION voice_room_analytics.purge()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  cutoff constant timestamptz := current_timestamp - interval '2160 hours';
  freeze_through constant date := (cutoff AT TIME ZONE 'Europe/Moscow')::date;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM voice_room_analytics.site) THEN
    RAISE EXCEPTION 'Configure the Umami website before running retention';
  END IF;
  -- The product-history lock pattern, in this separate database.
  PERFORM pg_advisory_xact_lock(hashtext('voice-room:metrics-history'));
  LOCK TABLE public.website_event IN SHARE ROW EXCLUSIVE MODE;
  -- Freeze a whole Moscow day when its first event may expire. Reads see
  -- exactly one copy of each day, even while part of its detail still exists.
  WITH new_days AS (
    INSERT INTO voice_room_analytics.frozen_day (day)
    SELECT DISTINCT (created_at AT TIME ZONE 'Europe/Moscow')::date
    FROM public.website_event WHERE created_at < cutoff
    ON CONFLICT DO NOTHING
    RETURNING day
  )
  INSERT INTO voice_room_analytics.frozen_acquisition
  SELECT live.* FROM voice_room_analytics.live_acquisition live JOIN new_days USING (day)
  WHERE live.day <= freeze_through;

  DELETE FROM public.event_data data WHERE data.created_at < cutoff OR EXISTS (
    SELECT 1 FROM public.website_event event
    WHERE event.event_id = data.website_event_id AND event.created_at < cutoff
  );
  DELETE FROM public.website_event WHERE created_at < cutoff;
  DELETE FROM public.session_data data WHERE data.created_at < cutoff OR EXISTS (
    SELECT 1 FROM public.session session WHERE session.session_id = data.session_id AND session.created_at < cutoff
  );
  DELETE FROM public.session_link link WHERE link.created_at < cutoff OR EXISTS (
    SELECT 1 FROM public.session session WHERE session.session_id = link.session_id AND session.created_at < cutoff
  );
  DELETE FROM public.session WHERE created_at < cutoff;
END;
$$;

REVOKE ALL ON FUNCTION voice_room_analytics.purge() FROM PUBLIC;
GRANT USAGE ON SCHEMA voice_room_analytics TO umami_reader, umami_retention;
GRANT SELECT ON voice_room_analytics.coverage, voice_room_analytics.acquisition TO umami_reader;
GRANT EXECUTE ON FUNCTION voice_room_analytics.purge() TO umami_retention;
COMMIT;
