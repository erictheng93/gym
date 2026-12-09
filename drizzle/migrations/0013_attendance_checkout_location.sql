ALTER TABLE attendances
  ADD COLUMN IF NOT EXISTS checkout_ip varchar(50),
  ADD COLUMN IF NOT EXISTS checkout_gps varchar(255);
