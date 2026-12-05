-- When we last tried to fetch a contact's profile photo. Meta's photo links expire after
-- a few days, so they are fetched again from time to time; a failed try is not repeated at once.
alter table contacts add column if not exists profile_pic_at timestamptz;
