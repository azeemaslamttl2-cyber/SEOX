-- Removes ONLY the website monitoring tables, and with them all monitoring history. Run by hand, never automatically,
-- and back the tables up first. No other table is touched.

DROP TABLE IF EXISTS site_monitor_settings;
DROP TABLE IF EXISTS site_monitors;
DROP TABLE IF EXISTS site_monitor_checks;
DROP TABLE IF EXISTS site_monitor_hours;
DROP TABLE IF EXISTS site_monitor_incidents;
DROP TABLE IF EXISTS site_monitor_insights;
