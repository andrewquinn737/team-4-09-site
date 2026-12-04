-- Show the seeded projects on the public site again. 029 flagged them is_sample, which hid
-- them (and the field entries filed against them) from Our work, the pillar pages and the
-- Impact map. The team wants them shown. Businesses keep their flag.
update projects set is_sample = false where is_sample;
