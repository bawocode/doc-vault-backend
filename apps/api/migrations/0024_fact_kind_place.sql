ALTER TABLE "document_facts" DROP CONSTRAINT "document_facts_kind";--> statement-breakpoint
ALTER TABLE "document_facts" ADD CONSTRAINT "document_facts_kind" CHECK ("document_facts"."kind" IN ('date_event','amount','party','identifier','place','term','obligation','review_item'));--> statement-breakpoint
-- The reaper re-extracts documents whose brief came from an older extractor.
GRANT SELECT ON document_briefs TO docvault_maint;
