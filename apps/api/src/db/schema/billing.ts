import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from './users.js';

const ts = (name: string) => timestamp(name, { withTimezone: true });

/**
 * Store purchases (Premium: remove ads). A purchase token belongs to exactly one account (unique across
 * all users, so one purchase can't unlock several accounts); verified with the store by the server.
 */
export const purchases = pgTable(
  'purchases',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    platform: text('platform').notNull(),
    productId: text('product_id').notNull(),
    purchaseToken: text('purchase_token').notNull(),
    orderId: text('order_id'),
    state: text('state').notNull(),
    purchasedAt: ts('purchased_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('purchases_token').on(t.platform, t.purchaseToken),
    index('purchases_user').on(t.userId),
    check('purchases_platform', sql`${t.platform} IN ('google_play')`),
    check('purchases_state', sql`${t.state} IN ('purchased','pending','refunded','revoked')`),
  ],
);
