REVOKE SELECT ON document_briefs FROM docvault_maint;
DELETE FROM document_facts WHERE kind = 'place';
ALTER TABLE "document_facts" DROP CONSTRAINT "document_facts_kind";
ALTER TABLE "document_facts" ADD CONSTRAINT "document_facts_kind" CHECK ("document_facts"."kind" IN ('date_event','amount','party','identifier','term','obligation','review_item'));
