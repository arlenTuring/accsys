-- Trip requests are filed in 104 now. Same as 暫停 in the form designer: no new
-- requests, filed ones stay readable, and an administrator can publish it again.
UPDATE "form_definitions" SET "status" = 'archived', "updated_at" = now(), "version" = "version" + 1 WHERE "key" = 'business-trip' AND "status" = 'published';
