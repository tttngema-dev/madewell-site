-- Made Well v23: where visitors are (shown on the admin page). Only place names are stored, never the IP address.
alter table site_events add column if not exists country text;
alter table site_events add column if not exists region text;
alter table site_events add column if not exists city text;
create index if not exists site_events_country on site_events (country);
