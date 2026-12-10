ALTER TABLE "travel_expense_cost_items" DROP CONSTRAINT IF EXISTS "travel_expense_cost_items_category_check";--> statement-breakpoint
ALTER TABLE "travel_expense_cost_items" ADD CONSTRAINT "travel_expense_cost_items_category_check" CHECK (category in ('機票費', '交通費', '車資', '日支費', '住宿費', '雜費', '膳雜費', '其他'));
