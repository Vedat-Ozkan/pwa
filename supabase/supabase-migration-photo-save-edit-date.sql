-- Every save of a report's content now moves updated_at forward and marks its
-- PDF as out of date, also a save that clears photos_purged_at. Only recording
-- a PDF leaves updated_at alone.
--
-- Run AFTER deploying the app version that reads purged_report_archives: the
-- version before it deletes an archived PDF when such a save moves updated_at.

create or replace function update_updated_at()
returns trigger language plpgsql as $$
begin
  if (new.pdf_path is distinct from old.pdf_path
      or new.pdf_generated_at is distinct from old.pdf_generated_at
      or new.pdf_deleted_at is distinct from old.pdf_deleted_at
      or new.pdf_storage is distinct from old.pdf_storage
      or new.pdf_migrated_at is distinct from old.pdf_migrated_at)
     and new.data             is not distinct from old.data
     and new.supervisor       is not distinct from old.supervisor
     and new.po_number        is not distinct from old.po_number
     and new.wo_number        is not distinct from old.wo_number
     and new.report_date      is not distinct from old.report_date
     and new.job_site_id      is not distinct from old.job_site_id
     and new.photos_purged_at is not distinct from old.photos_purged_at then
    return new;
  end if;

  new.updated_at = greatest(clock_timestamp(), old.updated_at + interval '1 microsecond');
  new.pdf_generated_at = null;
  return new;
end;
$$;
