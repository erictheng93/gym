-- Decision 109: a class can be marked "no cancellation after booking". bookings keeps what the member accepted
-- when booking, so changing the class later never binds members who had already booked. Re-run safe.
ALTER TABLE public.classes ADD COLUMN IF NOT EXISTS non_cancellable boolean NOT NULL DEFAULT false;
ALTER TABLE public.bookings ADD COLUMN IF NOT EXISTS non_cancellable boolean NOT NULL DEFAULT false;
