-- DocumentDto gained nextEvent (Document Intelligence P1). Sync is incremental, so documents extracted
-- before it would never be re-sent: touch them once so every phone pulls the new field.
UPDATE documents SET intel_status = intel_status
WHERE id IN (SELECT DISTINCT document_id FROM document_facts WHERE kind = 'date_event');
