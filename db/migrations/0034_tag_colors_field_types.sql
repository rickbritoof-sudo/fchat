-- Tags get a color (from a fixed palette) and fields get two new types:
-- 'phone' and 'choice' (a list of options, kept in custom_fields.options). Additive.
alter table tags add column if not exists color text;
alter table tags drop constraint if exists tags_color_check;
alter table tags add constraint tags_color_check check (color is null or color in ('blue', 'green', 'orange', 'violet', 'yellow', 'red', 'gray'));

alter table custom_fields add column if not exists options jsonb;
alter table custom_fields drop constraint if exists custom_fields_type_check;
alter table custom_fields add constraint custom_fields_type_check
  check (type in ('text', 'number', 'date', 'boolean', 'email', 'url', 'phone', 'choice'));
