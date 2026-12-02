CREATE TABLE IF NOT EXISTS cron_job_slots (
    name varchar PRIMARY KEY,
    last_slot varchar(16) NOT NULL
);
