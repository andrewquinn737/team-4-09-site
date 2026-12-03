-- 024 LinkedIn: count website visits and inquiries that come from LinkedIn, alongside
-- Facebook and Instagram. (LinkedIn's own follower/post numbers aren't pulled in yet;
-- social_accounts/daily/posts stay Meta-only.)
do $$
declare r record;
begin
  for r in select conrelid::regclass as tbl, conname from pg_constraint
           where contype = 'c' and conrelid in ('social_visits'::regclass, 'inquiries'::regclass)
             and pg_get_constraintdef(oid) like '%instagram%'
  loop
    execute format('alter table %s drop constraint %I', r.tbl, r.conname);
  end loop;
end $$;
alter table social_visits add constraint social_visits_source_check check (source in ('facebook', 'instagram', 'linkedin'));
alter table inquiries add constraint inquiries_referral_source_check check (referral_source in ('facebook', 'instagram', 'linkedin'));
