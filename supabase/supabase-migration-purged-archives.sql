-- Records once, for every report with purged photos, the archived PDF that is
-- now the only place those photos exist. Reports marked as purged that lost no
-- photo are left out. Only the server can read this table. Also stops app users from deleting photos in Supabase storage.
--
-- Run BEFORE deploying the app version that reads this table. Changes no
-- existing row, and running it again changes nothing.

begin;

create table if not exists purged_report_archives (
  report_id uuid primary key,
  pdf_path  text not null
);

alter table purged_report_archives enable row level security;
revoke all on purged_report_archives from anon, authenticated;
grant select on purged_report_archives to service_role;

insert into purged_report_archives (report_id, pdf_path)
select id, pdf_path
from reports
where photos_purged_at is not null
  and pdf_storage = 'r2'
  and pdf_path = id::text || '.pdf'
  and data @? '$.photos.*[*] ? (@.purged == true)'
on conflict do nothing;

drop policy if exists "authenticated deletes" on storage.objects;
drop policy if exists "allow all deletes" on storage.objects;

commit;

notify pgrst, 'reload schema';

-- Compare: 125 reports, 124 PDFs in R2, 116 marked purged, 106 recorded, 10 that
-- lost nothing, then zeros.
select
  count(*) as reports,
  count(*) filter (where r.pdf_storage = 'r2' and r.pdf_path is not null) as pdfs_in_r2,
  count(*) filter (where r.photos_purged_at is not null) as purged,
  count(a.report_id) as recorded,
  count(*) filter (
    where r.photos_purged_at is not null and not r.data @? '$.photos.*[*] ? (@.purged == true)'
  ) as marked_nothing_purged,
  count(*) filter (
    where r.data @? '$.photos.*[*] ? (@.purged == true)' and a.report_id is null
  ) as purged_photos_not_recorded,
  (select count(*) from pg_policies
    where schemaname = 'storage' and tablename = 'objects' and cmd in ('DELETE', 'ALL')) as photo_delete_policies
from reports r
left join purged_report_archives a on a.report_id = r.id;
