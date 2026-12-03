-- 025 Colors chosen in the visual editor (Admin > Pages & stories): one row per part of the
-- site (a banner, section, card or button) and the page it's on ('*' = every page, for the
-- header and footer). Served as /site-styles.css; delete a row to go back to the design.
create table if not exists site_styles (
  scope       text not null,                 -- page path like /about, or * for every page
  selector    text not null,                 -- which element, e.g. main > section:nth-of-type(3)
  label       text,                          -- what staff clicked, shown in the editor
  bg          text check (bg ~ '^#[0-9a-fA-F]{6}$'),
  fg          text check (fg ~ '^#[0-9a-fA-F]{6}$'),
  updated_by  int references users(id) on delete set null,
  updated_at  timestamptz not null default now(),
  primary key (scope, selector)
);
