-- Fundraising goals: "raised" and "donors" are worked out from real paid gifts, never typed in.
-- Before this, both were plain numbers anyone could edit, so a goal bar could show money that
-- was never given. Now:
--   * any change to a donation recalculates its goal (and the goal it moved from),
--   * any save of a goal recalculates it too, so a hand-typed number is replaced straight away,
--   * a goal's updated_at changes when its wording, target, dates or "active" change, so the
--     newest active goal is the one the website shows.
-- Test-mode gifts (livemode = false) are not real money and are left out.

create or replace function campaign_totals(cid int, out raised int, out donors int) as $$
  select coalesce(floor(sum(amount_cents) / 100.0), 0)::int,
         count(distinct lower(donor_email))::int
  from donations
  where campaign_id = cid and status = 'paid' and livemode is not false
$$ language sql stable;

create or replace function campaigns_before_save() returns trigger as $$
declare t record;
begin
  if tg_op = 'INSERT' then
    new.raised_amount := 0;
    new.donor_count := 0;
    new.updated_at := now();
    return new;
  end if;
  select * into t from campaign_totals(new.id);
  new.raised_amount := t.raised;
  new.donor_count := t.donors;
  if (new.title, new.summary, new.goal_amount, new.project_id, new.ends_on, new.active)
     is distinct from (old.title, old.summary, old.goal_amount, old.project_id, old.ends_on, old.active) then
    new.updated_at := now();
  else
    new.updated_at := old.updated_at;
  end if;
  return new;
end $$ language plpgsql;

drop trigger if exists campaigns_totals on campaigns;
create trigger campaigns_totals before insert or update on campaigns
  for each row execute function campaigns_before_save();

create or replace function donations_touch_campaign() returns trigger as $$
begin
  -- "set id = id" fires campaigns_before_save, which does the recount.
  if tg_op in ('UPDATE', 'DELETE') and old.campaign_id is not null then
    update campaigns set id = id where id = old.campaign_id;
  end if;
  if tg_op in ('INSERT', 'UPDATE') and new.campaign_id is not null
     and (tg_op = 'INSERT' or new.campaign_id is distinct from old.campaign_id
          or new.status is distinct from old.status or new.amount_cents is distinct from old.amount_cents
          or new.livemode is distinct from old.livemode or new.donor_email is distinct from old.donor_email) then
    update campaigns set id = id where id = new.campaign_id;
  end if;
  return null;
end $$ language plpgsql;

drop trigger if exists donations_campaign_totals on donations;
create trigger donations_campaign_totals after insert or update or delete on donations
  for each row execute function donations_touch_campaign();

-- Replace any typed-in totals with the real ones now.
update campaigns set id = id;
