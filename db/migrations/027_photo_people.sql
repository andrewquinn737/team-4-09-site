-- Whether a photo shows people who can be recognized. Every such photo needs a consent name
-- (not only photos of children); a photo of a place or a water tank doesn't.
-- Existing photos count as showing people, so their recorded consent names stay required.
alter table photos add column if not exists shows_people boolean not null default true;
