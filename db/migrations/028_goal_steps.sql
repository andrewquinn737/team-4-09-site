-- Steps along a fundraising goal ("$1,500 | First 3 water tanks"), one per line, shown on the
-- Give page with the goal's progress. Parsed by lib/goalSteps.js.
alter table campaigns add column if not exists milestones text;
