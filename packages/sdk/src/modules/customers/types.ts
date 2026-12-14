/**
 * The shopper's own customer record, as `customers.upsertForAuth` returns it:
 * identity and contact fields only.
 */
export interface ShopperCustomer {
  id: number;
  email: string;
  name: string;
  phone?: string | null;
  avatar_url?: string | null;
  /** ISO 8601 timestamp. */
  created_at: string;
  /** ISO 8601 timestamp. */
  updated_at: string;
}

/**
 * A merchant-side customer record.
 *
 * @deprecated No Storefront API route returns this shape; the shopper's own
 * record is {@link ShopperCustomer}. Kept for existing imports and removed in a
 * later release.
 */
export interface Customer {
  id: number;
  store_id: number;
  email: string;
  name: string;
  phone?: string | null;
  avatar_url?: string | null;
  user_id?: string | null;
  status: "active" | "inactive";
  notes?: string | null;
  created_at: Date;
  updated_at: Date;
  deleted_at?: Date | null;
  first_order_date?: string;
  last_order_date?: string;
  total_orders?: number;
  total_spent?: number;
  avg_order_value?: number;
}

export interface UpsertCustomerForAuthPayload {
  email: string;
  name: string;
  phone?: string | null;
  avatar_url?: string | null;
}
